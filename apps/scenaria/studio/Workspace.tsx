import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Divider, PanelToggle } from '../../../libs/scenaria/ui/index.tsx';
import { tour } from './tours/controls.ts';

export type WorkspaceSlots = {
  project: ReactNode;
  hierarchy: ReactNode;
  chat: ReactNode;
  canvas: ReactNode;
  inspector: ReactNode;
  toolbar?: ReactNode;
  inert?: boolean;
};

function focusCanvas(node: HTMLElement | null) {
  node?.focus();
}

export function Workspace({ project, hierarchy, chat, canvas, inspector, toolbar, inert = false }: WorkspaceSlots) {
  const prefix = useId();
  const left = `${prefix}-left`;
  const right = `${prefix}-right`;
  const upper = `${prefix}-upper`;
  const chatHeading = `${prefix}-chat`;
  const body = useRef<HTMLDivElement>(null);
  const [leftOpen, showLeft] = useState(true);
  const [rightOpen, showRight] = useState(true);
  const [leftWidth, setLeftWidth] = useState(296);
  const [rightWidth, setRightWidth] = useState(320);
  const [preferredUpperHeight, setUpperHeight] = useState(320);
  const [maxUpperHeight, setMaxUpperHeight] = useState(500);
  useLayoutEffect(() => {
    const node = body.current;
    if (!node) return;
    function measure(height: number) {
      setMaxUpperHeight(Math.min(500, Math.floor(height * 0.77)));
    }
    const observer = new ResizeObserver(() => measure(node.clientHeight));
    measure(node.clientHeight);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const upperHeight = Math.min(preferredUpperHeight, maxUpperHeight);
  return <div className="workspace" inert={inert}>
    <div className="workspace-toolbar">
      <PanelToggle label="left panel" expanded={leftOpen} controls={left} onToggle={() => showLeft(!leftOpen)} />
      <div className="workspace-tools">{toolbar}</div>
      <PanelToggle label="Inspector" expanded={rightOpen} controls={right} onToggle={() => showRight(!rightOpen)} />
    </div>
    <div className="workspace-body" ref={body}>
      <aside id={left} className="workspace-side" aria-label="Project tools" hidden={!leftOpen} style={{ width: leftWidth }}>
        <div id={upper} className="workspace-upper" style={{ height: upperHeight }}>
          <section><h2>Project</h2>{project}</section>
          <section><h2>Hierarchy</h2>{hierarchy}</section>
        </div>
        <Divider axis="y" label="Resize Chat" controls={upper} min={Math.min(170, maxUpperHeight)} max={maxUpperHeight}
          value={upperHeight} step={16} onChange={setUpperHeight} />
        <section className="workspace-chat" aria-labelledby={chatHeading}>
          <h2 id={chatHeading}>Chat</h2>
          {chat}
        </section>
      </aside>
      {leftOpen && <Divider axis="x" label="Resize left panel" controls={left} min={220} max={390}
        value={leftWidth} step={16} onChange={setLeftWidth} />}
      <section {...tour('scene')} aria-label="Scene canvas" className="workspace-canvas" tabIndex={-1}
        ref={focusCanvas}>
        {canvas}
      </section>
      {rightOpen && <Divider axis="x" label="Resize Inspector" controls={right} min={240} max={390}
        value={rightWidth} step={16} unitsPerPixel={-1} onChange={setRightWidth} />}
      <section {...tour('inspector')} id={right} aria-label="Inspector" className="workspace-side workspace-inspector"
        hidden={!rightOpen} style={{ width: rightWidth }}>
        <h2>Inspector</h2>
        {inspector}
      </section>
    </div>
  </div>;
}
