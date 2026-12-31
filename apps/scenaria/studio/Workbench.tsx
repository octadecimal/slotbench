import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { buttonClassName } from '@slotbench/ui/button';
import { MenuDivider } from '@slotbench/ui/menu';
import { Button, Divider, FieldError } from '../../../libs/scenaria/ui/index.tsx';
import { tour } from './tours/controls.ts';

function useMedia(query: string) {
  const [media] = useState(() => matchMedia(query));
  return useSyncExternalStore(listener => {
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, () => media.matches);
}

type Side = 'Chat' | 'Inspector';

export type PaneDestination = { side: Side; reveal: (pane: HTMLElement) => void };
const sides = ['Chat', 'Inspector'] as const;

export function WorkbenchIcon({ name, small }: {
  name: 'left' | 'right' | 'down' | 'search' | 'warning' | 'spin' | 'stop' | Side; small?: boolean;
}) {
  const paths = {
    left: 'm15 18-6-6 6-6', right: 'm9 18 6-6-6-6', down: 'm6 9 6 6 6-6',
    search: 'M16 16l5 5m-3-10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
    warning: 'M12 3 2 21h20L12 3Zm0 6v5m0 3v1',
    spin: 'M20 12a8 8 0 1 1-2.5-5.8M20 3v5h-5', stop: 'M7 7h10v10H7z',
    Chat: 'M4 5h16v11H9l-5 4z',
    Inspector: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4',
  };
  return <svg className={small ? 'workbench-icon small' : 'workbench-icon'} viewBox="0 0 24 24" aria-hidden="true">
    <path d={paths[name]} />
  </svg>;
}

export function WorkbenchSection({ label, count, meta, children, open, onToggle }: {
  label: string; count?: number; meta?: string | undefined; children: ReactNode; open: boolean; onToggle: () => void;
}) {
  const id = useId();
  return <>
    <Button tone="quiet" className={'workbench-section' + (count === undefined ? ' placement' : '')}
      aria-expanded={open} aria-controls={id} onClick={onToggle}>
      <WorkbenchIcon name={open ? 'down' : 'right'} small />{label}{(count ?? meta) !== undefined && <span>{count ?? meta}</span>}
    </Button>
    <div id={id} hidden={!open}>{children}</div>
  </>;
}

type AccountControls = ReactNode | { bar: ReactNode; menu: ReactNode };

function isAccountPair(value: AccountControls): value is { bar: ReactNode; menu: ReactNode } {
  return typeof value === 'object' && value !== null && 'bar' in value && 'menu' in value;
}

type WorkbenchProps = {
  identity: ReactNode;
  status: ReactNode;
  account?: AccountControls;
  toolbar: ReactNode;
  chat: ReactNode;
  chatHeader?: ReactNode;
  chatTop?: ReactNode;
  chatFooter?: ReactNode;
  chatRail?: { entries: number; attention: number } | undefined;
  preferredChatWidth?: number | undefined;
  canvas: ReactNode;
  inspector: ReactNode;
  inspectorAttention?: 'conflict' | 'history' | 'inspection' | undefined;
  destination?: PaneDestination | undefined;
  keepChatDuringReview?: boolean | undefined;
  inspectorFooter?: ReactNode;
  onReviewControlsReady?: (() => void) | undefined;
  actionError?: string | undefined;
  sceneActions?: ReactNode;
  selection?: string;
  lightingStrip?: boolean | undefined;
  onEscape: (closeOverlay: () => boolean) => boolean | 'review';
  onUndo: (redo: boolean) => boolean;
};

function isField(target: EventTarget | null) {
  return target instanceof HTMLElement && (target.isContentEditable ||
    !!target.closest('input, textarea, select, [role="textbox"], [role="combobox"]'));
}

export function Workbench({
  identity, status, account, toolbar, chat, chatHeader, chatTop, chatFooter, chatRail, preferredChatWidth, canvas, inspector, inspectorAttention, inspectorFooter,
  actionError, sceneActions, selection, lightingStrip, onEscape, onUndo, onReviewControlsReady, destination, keepChatDuringReview,
}: WorkbenchProps) {
  const prefix = useId();
  const root = useRef<HTMLDivElement>(null);
  const activeScene = useRef<HTMLElement>(null);
  const toolsMenu = useRef<HTMLDetailsElement>(null);
  const barAccount = useRef<HTMLSpanElement>(null);
  const accountFocus = useRef<'bar' | 'menu'>(undefined);
  const pendingAccountFocus = useRef<'bar' | 'menu'>(undefined);
  const phone = useMedia('(max-width: 640px)');
  const wasPhone = useRef(phone);
  const accountBar = isAccountPair(account) ? account.bar : account;
  const accountMenu = isAccountPair(account) ? account.menu : account;
  const previousAttention = useRef<{ reason: WorkbenchProps['inspectorAttention']; narrow: boolean }>(null);
  const lastControl = useRef<Partial<Record<Side, HTMLElement>>>({});
  const focusRequest = useRef<{ side: Side; restore: boolean; find?: boolean }>(null);
  const resizing = useRef<{ side: Side; divider: Element }>(null);
  const [width, setWidth] = useState(() => document.documentElement.clientWidth - 2);
  const [desktop, setDesktop] = useState({ Chat: true, Inspector: true });
  const [compact, setCompact] = useState<Side | null>();
  const [lastSide, setLastSide] = useState<Side>('Chat');
  const [preferred, setPreferred] = useState<{ Chat?: number; Inspector: number }>({ Inspector: 328 });
  const narrow = width < 1098;
  const overlay = width < 758;
  const compactSide = compact === undefined
    ? desktop[lastSide] ? lastSide : sides.find(side => desktop[side])
    : compact ?? undefined;
  const open = narrow ? { Chat: compactSide === 'Chat', Inspector: compactSide === 'Inspector' } : desktop;
  const sceneFooter = !open.Inspector && sceneActions &&
    <footer className="workbench-footer" aria-label="Scene review controls">{sceneActions}</footer>;
  const errorPane = open.Inspector ? 'Inspector' : open.Chat ? 'Chat' : 'Scene';
  const errorNotice = actionError && <div className="workbench-action-error">
    <FieldError id={prefix + '-action-error'}>{actionError}</FieldError>
  </div>;
  const maxWidth = narrow ? 360 : 560;
  const available = width - 300 - sides.reduce((sum, side) => sum + (open[side] ? 7 : 44), 0);
  const chatWidth = Math.min(preferred.Chat ?? preferredChatWidth ?? 392, maxWidth, Math.max(260, available - (open.Inspector ? 260 : 0)));
  const fitted = {
    Chat: chatWidth,
    Inspector: Math.min(preferred.Inspector, maxWidth, Math.max(260, available -
      (open.Chat ? chatWidth : 0))),
  };

  useLayoutEffect(() => {
    const node = root.current!;
    activeScene.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const active = document.activeElement;
      const divider = active?.closest('.workbench-side > [role="separator"]');
      const side = sides.find(item => divider?.getAttribute('aria-controls') === prefix + item);
      if (side && divider) resizing.current = { side, divider };
      const loc = node.querySelector<HTMLElement>('.workbench-bar .app-location');
      if (loc) {
        const pad = parseFloat(getComputedStyle(loc).paddingLeft);
        if (loc.clientWidth <= pad + 4) loc.dataset.empty = 'true';
        else delete loc.dataset.empty;
      }
      if (entry.target === node) setWidth(entry.contentRect.width);
    });
    observer.observe(node);
    const loc = node.querySelector<HTMLElement>('.workbench-bar .app-location');
    if (loc) observer.observe(loc);
    return () => observer.disconnect();
  }, [prefix]);

  useLayoutEffect(() => {
    const previous = previousAttention.current;
    previousAttention.current = { reason: inspectorAttention, narrow };
    const keepChat = inspectorAttention === 'inspection' && narrow && open.Chat && keepChatDuringReview;
    if (inspectorAttention && !open.Inspector && !keepChat && !destination &&
      (previous?.reason !== inspectorAttention || previous.narrow !== narrow)) {
      if (narrow) setCompact('Inspector');
      else setDesktop(panes => ({ ...panes, Inspector: true }));
      return;
    }
    // Focus the controls only after any automatic Inspector reveal has committed.
    onReviewControlsReady?.();
  });

  useLayoutEffect(() => {
    if (!destination) return;
    const { side, reveal } = destination;
    setLastSide(side);
    if (!open[side]) {
      if (narrow) setCompact(side);
      else setDesktop(panes => ({ ...panes, [side]: true }));
      return;
    }
    if (!narrow) setCompact(undefined);
    const pane = document.getElementById(prefix + side);
    if (pane) reveal(pane);
  });

  function closeTools(menu: HTMLDetailsElement, restore: boolean) {
    if (!menu.open) return;
    menu.open = false;
    if (restore) menu.querySelector('summary')?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (!narrow) return;
    function outside(event: MouseEvent) {
      const menu = toolsMenu.current;
      if (menu && event.target instanceof Node && !menu.contains(event.target)) {
        const focused = document.activeElement;
        closeTools(menu, focused === document.body || menu.contains(focused));
      }
    }
    document.addEventListener('click', outside);
    return () => document.removeEventListener('click', outside);
  }, [narrow]);

  useLayoutEffect(() => {
    const previousPhone = wasPhone.current;
    wasPhone.current = phone;
    if (previousPhone !== phone) {
      if (phone && accountFocus.current === 'bar') {
        pendingAccountFocus.current = 'menu';
        accountFocus.current = undefined;
      } else if (!phone && accountFocus.current === 'menu') {
        pendingAccountFocus.current = 'bar';
        accountFocus.current = undefined;
      }
    }
  }, [phone]);

  useLayoutEffect(() => {
    if (pendingAccountFocus.current === 'menu' && toolsMenu.current) {
      toolsMenu.current.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
      pendingAccountFocus.current = undefined;
    } else if (pendingAccountFocus.current === 'bar' && barAccount.current) {
      if (toolsMenu.current) toolsMenu.current.open = false;
      barAccount.current.querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
      pendingAccountFocus.current = undefined;
      accountFocus.current = 'bar';
    }
  });

  useLayoutEffect(() => {
    const resize = resizing.current;
    const request = focusRequest.current ?? (resize && !resize.divider.isConnected
      ? { side: resize.side, restore: false } : null);
    focusRequest.current = null;
    resizing.current = null;
    for (const side of sides) {
      const pane = document.getElementById(prefix + side);
      if (open[side] && request?.side !== side) continue;
      const focused = document.activeElement;
      const saved = lastControl.current[side];
      if (request?.side === side || (!open[side] && saved && (pane?.contains(focused) ||
          (focused === document.body && saved.dataset.workbenchFocused === 'true')))) {
        const find = request?.find && pane?.querySelector<HTMLInputElement>('input[type="search"]');
        const match = find || (request?.restore && saved?.isConnected && saved.getClientRects().length
          ? saved : (side === 'Chat' ? root.current?.querySelector<HTMLElement>('[data-pane-rail="Chat"]') : undefined)
            ?? root.current?.querySelector<HTMLElement>(`[data-pane-toggle="${side}"]`));
        (match ?? activeScene.current)?.focus({ preventScroll: true });
        if (saved) delete saved.dataset.workbenchFocused;
      }
    }
  });

  function toggle(side: Side, source?: HTMLElement) {
    const closing = open[side];
    const pane = document.getElementById(prefix + side);
    const active = document.activeElement;
    if (closing && (pane?.contains(active) || !source)) focusRequest.current = { side, restore: false };
    if (!closing) focusRequest.current = { side, restore: true };
    setLastSide(side);
    if (narrow) setCompact(closing ? null : side);
    else {
      setCompact(undefined);
      setDesktop({ ...desktop, [side]: !closing });
    }
  }

  useLayoutEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || document.querySelector('dialog:modal') ||
        !root.current?.contains(document.activeElement) && document.activeElement !== document.body ||
        event.target instanceof Element && event.target.closest('dialog[open], [role="dialog"], [aria-expanded="true"][role="combobox"]')) return;
      if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        // An unhandled Escape in a text field must not change its document context.
        const input = event.target instanceof HTMLInputElement ? event.target : undefined;
        if (isField(event.target) && !(input && ['range', 'checkbox', 'radio'].includes(input.type))) return;
        const handled = onEscape(() => {
          if (!overlay || !compactSide) return false;
          toggle(compactSide);
          return true;
        });
        if (!handled) return;
        if (handled === 'review') activeScene.current?.focus({ preventScroll: true });
        event.preventDefault();
      } else if (!isField(event.target)) {
        if (!event.ctrlKey && !event.metaKey && !event.shiftKey && (event.key === '[' || event.key === ']')) {
          toggle(event.key === '[' ? 'Chat' : 'Inspector');
          event.preventDefault();
        } else if (chatTop && event.key === '/' && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault();
          if (open.Chat) document.getElementById(prefix + 'Chat')?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
          else {
            toggle('Chat');
            focusRequest.current = { side: 'Chat', restore: true, find: true };
          }
        } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
          if (onUndo(event.shiftKey)) event.preventDefault();
        }
      }
    }
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  });

  function pane(side: Side, body: ReactNode, header?: ReactNode, footer?: ReactNode) {
    const left = side === 'Chat';
    const context = left ? chatRail ? chatRail.entries + ' loaded entries' : 'Conversation' : selection;
    const id = prefix + side;
    const divider = open[side] && !overlay && <Divider axis="x" label={'Resize ' + side}
      controls={id} min={260}
      max={Math.min(maxWidth, available - (open[left ? 'Inspector' : 'Chat'] ? fitted[left ? 'Inspector' : 'Chat'] : 0))}
      value={fitted[side]} step={16} unitsPerPixel={left ? 1 : -1}
      onChange={value => setPreferred(previous => ({ ...previous, [side]: value }))} />;
    return <div className={`workbench-side ${left ? 'left' : 'right'}`}>
      {!left && divider}
      <section {...!left && tour('inspector')} id={id} aria-label={side} className={'workbench-pane' + (left ? '' : ' workspace-inspector')}
        hidden={!open[side]} style={{ width: overlay ? 420 : fitted[side] }}
        onFocusCapture={event => {
          if (!event.target.closest('.workbench-collapse')) {
            const previous = lastControl.current[side];
            if (previous) delete previous.dataset.workbenchFocused;
            lastControl.current[side] = event.target;
            event.target.dataset.workbenchFocused = 'true';
          }
        }}
        onBlurCapture={event => {
          if (event.relatedTarget) delete event.target.dataset.workbenchFocused;
        }}>
        <header className="workbench-pane-header">
          <h2>{side}</h2>{header}
          <Button tone="quiet" icon className="workbench-collapse" aria-label={'Collapse ' + side}
            aria-controls={id} aria-expanded={true} onClick={event => toggle(side, event.currentTarget)}>
            <WorkbenchIcon name={left ? 'left' : 'right'} />
          </Button>
        </header>
        {errorPane === side && errorNotice}
        {side === 'Chat' && chatTop}
        <div className="workbench-scroll">{body}</div>
        {footer && <footer className="workbench-footer">{footer}</footer>}
      </section>
      {!open[side] && <Button tone="quiet" className="workbench-rail" data-pane-rail={side} aria-label={'Open ' + side}
        aria-description={left && chatRail ? context + ' · ' + chatRail.attention + ' need attention' : context}
        aria-expanded={false} aria-controls={id} onClick={event => toggle(side, event.currentTarget)}>
        <WorkbenchIcon name={side} /><strong>{side}</strong>
        {left && !!chatRail?.attention && <small className="workbench-rail-attention" aria-hidden="true">{chatRail.attention}</small>}
        {context && <span>{context}</span>}
      </Button>}
      {left && divider}
    </div>;
  }

  return <div className="workbench" ref={root} onFocusCapture={event => {
    if (!event.target.closest('.workbench-account')) pendingAccountFocus.current = undefined;
  }}>
    <header className="app-bar workbench-bar">
      {identity}
      <div className="workbench-tools">{narrow ? <details ref={toolsMenu} onKeyDown={event => {
        if (event.key === 'Escape' && event.currentTarget.open && !event.defaultPrevented) {
          event.preventDefault();
          closeTools(event.currentTarget, true);
        }
      }}>
        <summary className={buttonClassName({ variant: 'secondary' })}>Tools</summary><div className="workbench-tool-menu" onClick={event => {
          if (event.target instanceof Element && event.target.closest('button:enabled') && toolsMenu.current) {
            closeTools(toolsMenu.current, true);
          }
        }}>{toolbar}{phone && accountMenu && <div className="workbench-menu-account"
          onFocusCapture={() => { accountFocus.current = 'menu'; }}
          onBlurCapture={() => { accountFocus.current = undefined; }}>
          <MenuDivider />{accountMenu}
        </div>}</div>
      </details> : toolbar}</div>
      {status}
      {!phone && accountBar && <span ref={barAccount} className="user-menu workbench-account"
        onFocusCapture={() => { accountFocus.current = 'bar'; }}
        onBlurCapture={() => { accountFocus.current = undefined; }}>
        {accountBar}
      </span>}
      {sides.map(side => <Button key={side} className="workbench-toggle" data-pane-toggle={side}
        aria-controls={prefix + side} aria-expanded={open[side]} aria-label={(open[side] ? 'Hide ' : 'Show ') + side}
        onClick={event => toggle(side, event.currentTarget)}>{side}</Button>)}
    </header>
    <div className={overlay ? 'workbench-body overlay' : 'workbench-body'} data-lighting-strip={lightingStrip || undefined}>
      {pane('Chat', chat, chatHeader, chatFooter)}
      <section {...tour('scene')} className="workbench-scene" aria-label="Scene canvas" tabIndex={-1} ref={activeScene}>
        {canvas}
        {errorPane === 'Scene' && errorNotice}
        {!overlay && sceneFooter}
      </section>
      {pane('Inspector', inspector, undefined, open.Inspector && inspectorFooter)}
    </div>
    {overlay && sceneFooter}
  </div>;
}
