import { useEffect, useRef, useState, type ComponentPropsWithRef, type PointerEvent } from 'react';
import { Button as SharedButton } from '@slotbench/ui/button';
import { Chip, chipClassName, Dot, dotClassName } from '@slotbench/ui/chip';
import { dialogActionsClassName, dialogClassName } from '@slotbench/ui/dialog';
import { EmptyState, emptyStateClassName } from '@slotbench/ui/empty-state';
import { ErrorState } from '@slotbench/ui/error-state';
import { Field, fieldClassName, SelectField, TextAreaField } from '@slotbench/ui/field';
import { FieldError as SharedFieldError } from '@slotbench/ui/field-error';
import { MenuKey, menuKeyClassName } from '@slotbench/ui/menu';
import { Panel, PanelBody, panelClassName, PanelFooter, PanelHeader } from '@slotbench/ui/panel';
import { segmentedClassName } from '@slotbench/ui/segmented';
import { Skeleton, SkeletonBar } from '@slotbench/ui/skeleton';

export {
  Chip, chipClassName, dialogActionsClassName, dialogClassName, Dot, dotClassName, EmptyState,
  emptyStateClassName, ErrorState, Field, fieldClassName, MenuKey, menuKeyClassName, Panel, PanelBody,
  panelClassName, PanelFooter, PanelHeader, SelectField, segmentedClassName, Skeleton, SkeletonBar, TextAreaField,
};

type ButtonProps = Omit<ComponentPropsWithRef<typeof SharedButton>, 'variant'> & {
  tone?: 'primary' | 'quiet' | undefined;
  icon?: boolean | undefined;
};

export function Button({ tone, size, wrap, icon, className, type = 'button', ...props }: ButtonProps) {
  const variant = tone === 'primary' ? 'primary' : tone === 'quiet' ? 'quiet' : 'secondary';
  const classes = [icon ? 'button-icon' : undefined, className].filter(Boolean).join(' ') || undefined;
  return <SharedButton type={type} variant={variant} size={size} wrap={wrap} className={classes} {...props} />;
}

export function PanelToggle({ label, expanded, controls, onToggle }: {
  label: string;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
}) {
  const action = `${expanded ? 'Hide' : 'Show'} ${label}`;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const open = !dismissed && (hovered || focused);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === 'Escape') setDismissed(true);
    }
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [open]);
  const text = label.slice(0, 1).toUpperCase() + label.slice(1);
  return <span className="panel-toggle"
    onMouseEnter={() => { setHovered(true); setDismissed(false); }}
    onMouseLeave={() => setHovered(false)}>
    <Button tone="quiet" aria-label={action} aria-controls={controls} aria-expanded={expanded}
      onFocus={() => { setFocused(true); setDismissed(false); }}
      onBlur={() => setFocused(false)}
      onClick={onToggle}>
      {text}
    </Button>
    {open && <span className="panel-hint" role="tooltip">{action}</span>}
  </span>;
}

/** A page can't capture a pointer it made up, so a tour's simulated drag goes on without. */
export function capturePointer({ isTrusted, currentTarget, pointerId }: PointerEvent) {
  if (isTrusted) currentTarget.setPointerCapture(pointerId);
}

export function Divider({ label, controls, axis, value, min, max, step, unitsPerPixel = 1, onChange, className, ...marks }: {
  label: string;
  controls: string;
  axis: 'x' | 'y';
  value: number;
  min: number;
  max: number;
  step: number;
  unitsPerPixel?: number | (() => number);
  onChange: (value: number) => void;
  className?: string;
}) {
  const drag = useRef<{ id: number; origin: number; start: number; scale: number } | null>(null);
  const change = (next: number) => onChange(Math.round(Math.max(min, Math.min(max, next))));
  const coordinate = ({ clientX, clientY }: { clientX: number; clientY: number }) => axis === 'x' ? clientX : clientY;
  const end = (event: PointerEvent) => {
    if (drag.current?.id === event.pointerId) drag.current = null;
  };
  return <div {...marks}
    className={['ember-divider', className].filter(Boolean).join(' ')}
    role="separator"
    tabIndex={0}
    aria-label={label}
    aria-controls={controls}
    aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
    aria-valuemin={min}
    aria-valuemax={max}
    aria-valuenow={value}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      event.currentTarget.focus();
      capturePointer(event);
      const scale = typeof unitsPerPixel === 'function' ? unitsPerPixel() : unitsPerPixel;
      drag.current = { id: event.pointerId, origin: coordinate(event), start: value, scale };
    }}
    onPointerMove={event => {
      const active = drag.current;
      if (active?.id === event.pointerId) change(active.start + (coordinate(event) - active.origin) * active.scale);
    }}
    onPointerUp={end}
    onPointerCancel={end}
    onLostPointerCapture={end}
    onKeyDown={event => {
      const direction = typeof unitsPerPixel === 'number' ? Math.sign(unitsPerPixel) : 1;
      const keys: Record<string, number> = axis === 'x'
        ? { ArrowLeft: value - step * direction, ArrowRight: value + step * direction }
        : { ArrowUp: value - step * direction, ArrowDown: value + step * direction };
      const next = event.key === 'Home' ? min : event.key === 'End' ? max : keys[event.key];
      if (next === undefined) return;
      event.preventDefault();
      change(next);
    }}
  />;
}

export function FieldError({ id, children }: { id: string; children?: string | undefined }) {
  return <SharedFieldError id={id}>{children}</SharedFieldError>;
}
