import { useId, useRef, type CSSProperties, type ReactNode } from 'react';
import { Divider } from './controls.tsx';

export function Comparison({ label, before, after, value, onChange }: {
  label: string;
  before: ReactNode;
  after: ReactNode;
  value: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const frame = useRef<HTMLDivElement>(null);
  return <div className="ember-comparison" ref={frame} style={{ '--split': `${value}%` } as CSSProperties}>
    <div id={id} className="ember-comparison-layers">
      <div className="ember-comparison-before">{before}</div>
      <div className="ember-comparison-after">{after}</div>
    </div>
    <Divider label={label} controls={id} axis="x" className="ember-comparison-divider"
      value={value} min={0} max={100} step={5}
      unitsPerPixel={() => 100 / Math.max(1, frame.current?.clientWidth ?? 0)} onChange={onChange} />
  </div>;
}
