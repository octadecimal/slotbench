import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { drawingBudget, drawingWork, opWork, type BuiltScene, type Dimensions, type Point, type Region, type ShapeDrawing, type ShapeOp } from '../../../../libs/scenaria/contracts/index.ts';
import { fitsDrawing, fitStroke, hasRoom, nudgePart, outlineBounds, propSwatches, redraw, shapeRoom, simplifyStroke, widestStretch,
  type Picture, type Room, type RoomLimit } from '../../../../libs/scenaria/shapes/index.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { tour, type Control } from '../tours/controls.ts';
import { basePicture, cutoutIn, defaultPart, type Files } from './cutout.ts';
import type { Drawings, SavedDrawing } from './drawings.ts';

export type Tool = ShapeOp['tool'];
type Step = {
  variantId: string; elementId: string; name: string; prompt: string;
  found: Room; base: Picture; swatches: string[];
};

function same(a: Region | undefined, b: Region | undefined) {
  return !!a && !!b && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function prop(scene: BuiltScene, elementId: string) {
  const element = scene.hierarchy.elements.find(node => node.id === elementId);
  if (element?.kind !== 'prop') return;
  const variant = scene.variants.find(item => item.id === element.variantId);
  return variant && { element, variant };
}

/** The room a registered prop can be redrawn in, if its outline has any space there. */
export function drawingRoom(scene: BuiltScene, elementId: string, files: Files): Room | undefined {
  const target = prop(scene, elementId);
  if (!target?.variant.maskId || !target.variant.effects) return;
  const found = shapeRoom(scene, elementId);
  const picture = found && cutoutIn(target.variant, found.room, files);
  return picture && hasRoom(picture.alpha, found.room) ? found : undefined;
}

function bitmap({ width, height, rgba, alpha }: Picture) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const data = new ImageData(width, height);
  data.data.set(rgba);
  for (let i = 0; i < alpha.length; i++) data.data[i * 4 + 3] = alpha[i]!;
  canvas.getContext('2d')!.putImageData(data, 0, 0);
  return canvas;
}

function copy(picture: Picture): Picture {
  return { ...picture, rgba: picture.rgba.slice(), alpha: picture.alpha.slice() };
}

export function savedDrawing(drawings: Drawings, elementId: string, variantId: string | undefined, room: Region | undefined) {
  const saved = drawings.saved(elementId);
  // A drawing fits only the artwork and room it was made in.
  if (saved && saved.variantId === variantId && same(saved.drawing.room, room)) return saved;
}

const limitNames: Record<RoomLimit, string> = {
  picture: 'Source picture ends', reels: 'Reels start', prop: 'Next prop starts', reach: 'Room ends',
};
const margin = 34;

type View = { scale: number; x: number; y: number };
function fit(outer: Region, into: Region): View {
  const scale = Math.min(into.width / outer.width, into.height / outer.height);
  return { scale, x: into.x + (into.width - outer.width * scale) / 2 - outer.x * scale,
    y: into.y + (into.height - outer.height * scale) / 2 - outer.y * scale };
}

function hatch(ctx: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, step: number) {
  if (width <= 0 || height <= 0) return;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, width, height);
  ctx.clip();
  ctx.fillStyle = '#1b1918';
  ctx.fillRect(x, y, width, height);
  ctx.strokeStyle = '#4c4541';
  ctx.lineWidth = step / 9;
  for (let k = -height; k < width + height; k += step) {
    ctx.beginPath();
    ctx.moveTo(x + k, y + height);
    ctx.lineTo(x + k + height, y);
    ctx.stroke();
  }
  ctx.restore();
}

type RoomView = {
  room: Room; image: CanvasImageSource; ghost?: CanvasImageSource | undefined; title?: string;
  limits?: { alpha: Uint8Array; atLimit: boolean };
};

// Draw one room: the prop on a plain ground, with what lies outside it hatched.
function paintRoom(ctx: CanvasRenderingContext2D, into: Region, { room: found, image, ghost, title, limits }: RoomView) {
  const { room } = found;
  const outer = { x: room.x - margin, y: room.y - margin, width: room.width + 2 * margin, height: room.height + 2 * margin };
  const view = fit(outer, into);
  const px = 1 / view.scale;
  ctx.save();
  ctx.translate(view.x, view.y);
  ctx.scale(view.scale, view.scale);
  ctx.beginPath();
  // A title stays whole where the margin above a small room is too thin for it.
  const above = title ? Math.max(0, 24 * px - margin) : 0;
  ctx.rect(outer.x, outer.y - above, outer.width, outer.height + above);
  ctx.clip();
  ctx.fillStyle = '#3a3633';
  ctx.fillRect(room.x, room.y, room.width, room.height);
  const text = (value: string, x: number, y: number, align: CanvasTextAlign = 'center', color = '#d3c8bf') => {
    ctx.font = `600 ${11.5 * px}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  };
  if (limits) {
    hatch(ctx, outer.x, outer.y, margin, outer.height, 9 * px);
    hatch(ctx, room.x + room.width, outer.y, margin, outer.height, 9 * px);
    hatch(ctx, room.x, outer.y, room.width, margin, 9 * px);
    hatch(ctx, room.x, room.y + room.height, room.width, margin, 9 * px);
  }
  ctx.imageSmoothingEnabled = view.scale < 3;
  if (ghost) {
    ctx.globalAlpha = 0.28;
    ctx.drawImage(ghost, room.x, room.y);
    ctx.globalAlpha = 1;
  }
  ctx.drawImage(image, room.x, room.y);
  if (limits) {
    ctx.setLineDash([6 * px, 5 * px]);
    ctx.lineWidth = 1.5 * px;
    ctx.strokeStyle = limits.atLimit ? '#ffd166' : '#d3c8bf';
    ctx.strokeRect(room.x, room.y, room.width, room.height);
    ctx.setLineDash([]);
    const bounds = outlineBounds(limits.alpha, room);
    const left = bounds ? bounds.x : room.width, right = bounds ? room.width - bounds.x - bounds.width : room.width;
    const y = room.y + 16 * px;
    const names = [left, right].map(space => space > 0 ? space + ' px of room' : 'No room left') as [string, string];
    text(names[0], room.x + 6 * px, y, 'left', left > 0 ? '#d3c8bf' : '#ffd166');
    // A narrow room has no space for both counts on one line.
    const crowded = ctx.measureText(names[0]).width + ctx.measureText(names[1]).width + 24 * px > room.width;
    text(names[1], room.x + room.width - 6 * px, y + (crowded ? 15 * px : 0), 'right', right > 0 ? '#d3c8bf' : '#ffd166');
    for (const [name, x] of [[found.limits.left, room.x - 12 * px], [found.limits.right, room.x + room.width + 20 * px]] as const) {
      ctx.save();
      ctx.translate(x, room.y + room.height / 2);
      ctx.rotate(-Math.PI / 2);
      text(limitNames[name], 0, 0);
      ctx.restore();
    }
  }
  if (title) text(title, room.x + room.width / 2, room.y - 12 * px, 'center', '#fffaf5');
  ctx.restore();
  return view;
}

// Keep the backing store at the screen's size. The drawing itself is redrawn at source size.
function useSurface(paint: (ctx: CanvasRenderingContext2D, size: Dimensions) => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(paint);
  const repaint = useRef(() => {});
  // One observer for the life of the canvas.
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    repaint.current = () => {
      const width = node.clientWidth, height = node.clientHeight, ratio = Math.min(2, window.devicePixelRatio || 1);
      if (!width || !height) return;
      if (node.width !== Math.round(width * ratio) || node.height !== Math.round(height * ratio)) {
        node.width = Math.round(width * ratio);
        node.height = Math.round(height * ratio);
      }
      const ctx = node.getContext('2d')!;
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      latest.current(ctx, { width, height });
    };
    const observer = new ResizeObserver(() => repaint.current());
    observer.observe(node);
    return () => {
      observer.disconnect();
      repaint.current = () => {};
    };
  }, []);
  useLayoutEffect(() => {
    latest.current = paint;
    repaint.current();
  });
  return [canvas, repaint] as const;
}

/** Original and result, each in the prop's room. */
export function SideBySide({ room: region, original, result }: { room: Region; original: Picture; result: Picture }) {
  const images = useMemo(() => [bitmap(original), bitmap(result)] as const, [original, result]);
  const room: Room = { room: region, limits: { left: 'reach', right: 'reach', top: 'reach', bottom: 'reach' } };
  const [canvas] = useSurface((ctx, { width, height }) => {
    const half = { x: 0, y: 0, width: width / 2 - 6, height };
    paintRoom(ctx, half, { room, image: images[0], title: 'Original' });
    paintRoom(ctx, { ...half, x: width / 2 + 6 }, { room, image: images[1], title: 'Result' });
  });
  return <div className="shape-step" data-view="review">
    <canvas ref={canvas} className="shape-pad" role="img" aria-label="Original and result, side by side" />
  </div>;
}

const fullNote = 'This drawing is full, so the stroke stops here. Undo a change or reset it to draw more.';

function Pad({ step, picture, brush, allow, tool, part, showOriginal, busy, stroke, choosePart, keys, say }: {
  step: Step; picture: Picture; tool: Tool; part: Region | undefined;
  // The stroke in progress is drawn here, on the canvas alone. It joins the drawing on release.
  brush: { color: string; size: number }; allow: (points: Point[]) => boolean;
  showOriginal: boolean; busy: boolean; stroke: (points: Point[]) => void; choosePart: (part: Region | undefined) => void;
  keys: (event: KeyboardEvent<HTMLDivElement>) => void; say: (note: string) => void;
}) {
  const { room } = step.found;
  const original = useMemo(() => bitmap(step.base), [step.base]);
  const image = useMemo(() => bitmap(picture), [picture]);
  const view = useRef<View>({ scale: 1, x: 0, y: 0 });
  // The part box is placed from the view the canvas last painted with.
  const [{ scale, x, y }, place] = useState(view.current);
  const [box, setBox] = useState<Region>();
  const drag = useRef<{ pointer: number; points: Point[]; from?: Point; full?: boolean } | null>(null);
  const atLimit = useRef(false);
  const said = useRef('');
  const frame = useRef(0);
  const [canvas, repaint] = useSurface((ctx, { width, height }) => {
    const next = paintRoom(ctx, { x: 0, y: 0, width, height }, {
      room: step.found, image: showOriginal ? original : image, ghost: showOriginal ? undefined : original,
      limits: { alpha: showOriginal ? step.base.alpha : picture.alpha, atLimit: atLimit.current },
    });
    const last = view.current;
    view.current = next;
    if (next.scale !== last.scale || next.x !== last.x || next.y !== last.y) place(next);
    const points = drag.current?.from ? undefined : drag.current?.points;
    if (points?.length) {
      ctx.save();
      ctx.translate(next.x, next.y);
      ctx.scale(next.scale, next.scale);
      ctx.beginPath();
      ctx.rect(room.x, room.y, room.width, room.height);
      ctx.clip();
      ctx.lineCap = ctx.lineJoin = 'round';
      ctx.lineWidth = brush.size;
      ctx.strokeStyle = brush.color;
      ctx.beginPath();
      ctx.moveTo(points[0]!.x, points[0]!.y);
      for (const at of points) ctx.lineTo(at.x, at.y);
      ctx.stroke();
      ctx.restore();
    }
    if (busy) {
      ctx.fillStyle = '#242120b0';
      ctx.fillRect(0, 0, width, height);
    }
  });
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const shown = box ?? (tool === 'stretch' ? part : undefined);

  function point(event: PointerEvent<HTMLCanvasElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const at = { x: (event.clientX - rect.left - view.current.x) / view.current.scale,
      y: (event.clientY - rect.top - view.current.y) / view.current.scale };
    const inside = { x: Math.max(room.x, Math.min(room.x + room.width, at.x)),
      y: Math.max(room.y, Math.min(room.y + room.height, at.y)) };
    return { inside, past: inside.x !== at.x || inside.y !== at.y };
  }
  // A notice changes far less often than the pointer moves.
  function tell(note: string) {
    if (said.current !== note) say(said.current = note);
  }
  function end() {
    drag.current = null;
    atLimit.current = false;
    setBox(undefined);
    repaint.current();
  }
  function pointer(event: PointerEvent<HTMLCanvasElement>) {
    if (busy) return;
    const { inside, past } = point(event);
    if (event.type === 'pointerdown') {
      // A press outside the room starts nothing.
      if (drag.current || event.button !== 0 || past) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { pointer: event.pointerId, points: [], ...(tool === 'stretch' && { from: inside }) };
      if (tool === 'stretch') choosePart(undefined);
    }
    const current = drag.current;
    if (current?.pointer !== event.pointerId) return;
    if (current.from) {
      const from = current.from;
      const left = Math.round(Math.min(from.x, inside.x)), top = Math.round(Math.min(from.y, inside.y));
      const next = { x: left, y: top, width: Math.round(Math.max(from.x, inside.x)) - left,
        height: Math.round(Math.max(from.y, inside.y)) - top };
      if (event.type === 'pointerup') {
        end();
        choosePart(next.width >= 6 && next.height >= 4 ? next : undefined);
      } else setBox(next);
      return;
    }
    // Nothing is drawn past the room. The stroke follows its edge instead.
    const last = current.points.at(-1);
    if (!current.full && (!last || Math.hypot(inside.x - last.x, inside.y - last.y) >= 0.5)) {
      current.points.push(inside);
      // Nor past what one drawing may hold. The stroke stops there.
      if (!allow(current.points)) {
        current.points.pop();
        current.full = true;
      }
    }
    atLimit.current = past;
    if (event.type === 'pointerup') {
      const { points, full } = current;
      end();
      tell(full ? fullNote : '');
      stroke(points);
    } else {
      tell(current.full ? fullNote : past ? 'The room ends at the dashed line. Nothing is drawn past it.' : '');
      frame.current ||= requestAnimationFrame(() => {
        frame.current = 0;
        repaint.current();
      });
    }
  }
  return <div className="shape-step" data-busy={busy}>
    <canvas ref={canvas} className="shape-pad" data-tool={tool} role="img"
      aria-label={'Drawing of ' + step.name + '. Use the tools in the Inspector.'}
      onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
      onLostPointerCapture={() => { if (drag.current) end(); }} />
    {shown && !busy && <div {...tour('part')} className="shape-part" tabIndex={box ? -1 : 0} role="group" onKeyDown={keys}
      aria-label="Part to stretch. Arrow keys move it. Shift and arrow keys resize it."
      style={{ left: shown.x * scale + x, top: shown.y * scale + y, width: shown.width * scale, height: shown.height * scale }} />}
  </div>;
}

function Range({ label, min, max, value, disabled, change, name }: {
  label: string; name?: Control; min: number; max: number; value: number; disabled?: boolean; change: (value: number) => void;
}) {
  return <label>{label}<input {...name && tour(name)} type="range" min={min} max={max} value={value} disabled={disabled}
    onChange={event => change(Number(event.target.value))} /></label>;
}

export type ShapeRequest = { elementId: string; variantId: string; prompt: string; drawing: ShapeDrawing };

/**
 * The drawing step for a shape change. The artist alters the prop's outline
 * here, then the whole prop is painted again from that drawing.
 */
export function useShapeStep({ scene, files, drawings, load, paint, ready, running: runningFor, changed }: {
  scene: BuiltScene; files: () => Files; drawings: Drawings; ready: boolean;
  // What to show while a prop's drawing is being painted, if it is.
  running: (elementId: string) => ReactNode;
  // The open drawing was closed because its artwork or room changed elsewhere.
  changed: (elementId: string) => void;
  load: (id: string, size: Dimensions) => Promise<void>;
  paint: (request: ShapeRequest) => Promise<boolean>;
}) {
  const [step, setStep] = useState<Step>();
  const [ops, setOps] = useState<ShapeOp[]>([]);
  const [tool, setTool] = useState<Tool>('brush');
  const [color, setColor] = useState('#808080');
  const [size, setSize] = useState(10);
  const [eraseSize, setEraseSize] = useState(10);
  const [part, setPart] = useState<Region>();
  // True while the last change is the stretch that the Width slider adjusts.
  const [live, setLive] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [note, say] = useState('');
  const [sending, setSending] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const room = step?.found.room;
  const drawn = useMemo(() => step && redraw(copy(step.base), ops, step.found.room), [step, ops]);
  const used = useMemo(() => drawingWork(ops), [ops]);
  // A drawing holds 64 changes and 4096 points. A stroke past either stops as it starts.
  const spare = ops.length < 64 && ops.reduce((count, op) => count + ('points' in op ? op.points.length : 0), 0) < 4096;
  const running = step && runningFor(step.elementId);
  const current = step && prop(scene, step.elementId);
  const stale = !!step && (current?.variant.id !== step.variantId || !same(shapeRoom(scene, step.elementId)?.room, room));
  // The artwork or its room changed under the drawing. Its strokes no longer fit.
  useEffect(() => {
    if (!stale || !step) return;
    close();
    changed(step.elementId);
    // Only the change itself closes the drawing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stale]);
  // Keyboard focus follows the step: to its tools when it opens, and to Cancel while it is painted.
  // It moves as they appear, so a tour that opened the step knows when to take it back.
  const opened = step ? step.elementId + ':' + step.variantId : '';
  const waiting = !!running;
  useLayoutEffect(() => {
    if (!opened) return;
    const controls = panel.current;
    (controls?.querySelector<HTMLElement>('[role="group"] button[aria-pressed="true"]') ?? controls?.querySelector('button'))?.focus();
  }, [opened, waiting]);

  // Focus moves on once the change is drawn, unless the artist has moved it by then. A tour's click leaves it alone.
  function focus(label: string, { isTrusted }: MouseEvent) {
    if (!isTrusted) return;
    const from = document.activeElement;
    requestAnimationFrame(() => {
      if (![from, document.body].includes(document.activeElement)) return;
      [...panel.current?.querySelectorAll('button') ?? []].find(button => button.textContent === label)?.focus();
    });
  }
  function choose(next: Tool, from = step) {
    setTool(next);
    setLive(false);
    say('');
    if (next === 'stretch' && from) setPart(value => value ?? defaultPart(from.base, from.found.room));
  }
  async function open(elementId: string, prompt: string, first: Tool, drawing?: ShapeDrawing, run = false,
    wanted = () => true) {
    const target = prop(scene, elementId);
    const found = target && drawingRoom(scene, elementId, files());
    if (!target || !found || (drawing && !same(drawing.room, found.room))) throw new Error('No room to draw in');
    await load(target.variant.sourceId, target.variant.crop.source);
    // The artist went elsewhere while the picture loaded.
    if (!wanted()) return;
    const base = basePicture(target.variant, found.room, files());
    if (!base) throw new Error('Artwork unavailable');
    const swatches = propSwatches(base);
    const next = { variantId: target.variant.id, elementId, name: target.element.name, prompt, found, base, swatches };
    setStep(next);
    setOps(drawing?.ops ?? []);
    setColor(swatches[0] ?? '#808080');
    setPart(undefined);
    setShowOriginal(false);
    choose(drawing ? drawing.ops.at(-1)!.tool : first, next);
    if (run && drawing) await send(next, drawing.ops);
  }
  function close() {
    setStep(undefined);
    setOps([]);
    say('');
  }
  const full = 'This drawing is full. Undo a change or reset it to draw more.';
  function stroke(points: Point[]) {
    if (!points.length || tool === 'stretch' || !room) return;
    // Keep the points that leave a straight run, so a shaky hand still draws a clean edge.
    let kept = simplifyStroke(points);
    for (let tolerance = 4; kept.length > 512; tolerance += 2) kept = simplifyStroke(points, tolerance);
    // Only what the API accepts joins the drawing.
    const whole = tool === 'brush' ? { tool, color, size, points: kept } : { tool: 'erase' as const, size: eraseSize, points: kept };
    const fitted = fitStroke(room, ops, whole);
    if (!fitted) return say(full);
    if (fitted !== whole) say(fullNote);
    setOps([...ops, fitted]);
    setLive(false);
  }
  const widest = part && room ? widestStretch(room, part) : 0;
  const last = ops.at(-1);
  const width = live && last?.tool === 'stretch' ? last.width : part?.width ?? 0;
  function stretchTo(pixels: number) {
    if (!part || !room) return;
    const next = Math.max(part.width, Math.min(widest, Math.round(pixels)));
    const rest = live ? ops.slice(0, -1) : ops;
    const stretched: ShapeOp[] = next > part.width ? [...rest, { tool: 'stretch', box: part, width: next }] : rest;
    if (stretched.length && !fitsDrawing(room, stretched)) return say(full);
    setOps(stretched);
    setLive(next > part.width);
    say(next >= widest ? 'That is as wide as the room allows.' : '');
  }
  function movePart(next: Region | undefined) {
    setPart(next);
    setLive(false);
    say('');
  }
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    const move = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!move || !part || !room) return;
    event.preventDefault();
    const [dx, dy] = [move[0]! * 4, move[1]! * 4];
    movePart(nudgePart(part, room, dx, dy, event.shiftKey));
  }
  const saved = (): SavedDrawing | undefined => step && ops.length
    ? { variantId: step.variantId, prompt: step.prompt, drawing: { room: step.found.room, ops } } : undefined;
  function save() {
    if (!step) return;
    const value = saved();
    if (!drawings.keep(step.elementId, value) && value) return say('This browser couldn’t save the drawing. It is still open here.');
    close();
  }
  function discard() {
    if (step) drawings.keep(step.elementId);
    close();
  }
  async function send(from = step, changes = ops) {
    if (!from || !changes.length || sending) return;
    const { elementId, variantId, prompt } = from;
    const drawing = { room: from.found.room, ops: changes };
    setSending(true);
    say('');
    // A reload during the run still finds the drawing here.
    drawings.keep(elementId, { variantId, prompt, drawing });
    try { await paint({ elementId, variantId, prompt, drawing }); }
    finally { setSending(false); }
  }
  // A prop's result arrived. Its drawing now travels with the candidate. Another prop's drawing is left alone.
  function finish(elementId: string) {
    drawings.keep(elementId);
    if (step?.elementId === elementId) close();
  }
  // A notice about one prop's drawing, shown only while that drawing is open.
  function tell(elementId: string, text: string) {
    if (step?.elementId === elementId) say(text);
  }

  const overlay = step && drawn && <Pad key={step.variantId} step={step} picture={drawn} tool={tool}
    brush={tool === 'brush' ? { color, size } : { color: '#3a3633', size: eraseSize }}
    allow={points => spare && opWork({ tool: 'erase', size: tool === 'brush' ? size : eraseSize, points }) <= drawingBudget - used}
    part={part} showOriginal={showOriginal} busy={sending || !!running} stroke={stroke} choosePart={movePart} keys={keys} say={say} />;

  let inspector: ReactNode;
  if (step && running) {
    inspector = <div className="shape-controls" ref={panel}>{running}<p className="shape-note" role="status">{note}</p></div>;
  } else if (step) {
    const count = ops.length;
    const max = part ? Math.max(100, Math.round(widest / part.width * 100)) : 100;
    const percent = part ? Math.round(width / part.width * 100) : 100;
    const toolButton = (id: Tool, label: string) => <Button {...id === 'stretch' && tour(id)} aria-pressed={tool === id} disabled={sending}
      onClick={event => { choose(id); focus(label, event); }}>{label}</Button>;
    inspector = <div className="shape-controls" ref={panel}>
      <div className="comparison-target"><h3>Draw the change</h3><span className="conversation-chip">Structure Control</span></div>
      <blockquote>{step.prompt}</blockquote>
      <p className="shape-quiet">Draw the new outline. The result follows it closely, so keep it simple.</p>
      <div className="scene-row" role="group" aria-label="Tool">
        {toolButton('brush', 'Brush')}{toolButton('stretch', 'Stretch')}{toolButton('erase', 'Erase')}
      </div>
      {tool === 'brush' && <>
        <div className="shape-field">Color from the prop
          <div className="shape-swatches">
            {step.swatches.map(hex => <button key={hex} type="button" style={{ background: hex }} aria-label={'Color ' + hex}
              aria-pressed={color === hex} onClick={() => setColor(hex)} />)}
            <label><input type="color" value={color} aria-label="Other color"
              onChange={event => setColor(event.target.value.toLowerCase())} />Other</label>
          </div>
        </div>
        <Range label={'Size · ' + size + ' source px'} min={3} max={30} value={size} change={setSize} />
        <p className="shape-quiet">For an added part, such as a leaf or a handle. Paint it as a flat shape. Strokes are
          smoothed for you, and shading comes later.</p>
      </>}
      {tool === 'stretch' && <>
        <p className="shape-quiet">For a wider part, such as a base. Drag a box over it, or move the box with the arrow
          keys, then set its width. Each stretched part gets a lit top edge, so two parts read as two steps.</p>
        {/* One step is one source pixel, so a small part can still be widened by keyboard. */}
        <Range name="width" label={'Width · ' + percent + '%'} min={part?.width ?? 0} max={Math.max(widest, part?.width ?? 0)} value={width}
          disabled={!part || widest <= part.width || sending} change={stretchTo} />
        <p className="shape-quiet">{!part ? 'No part chosen yet.' : widest <= part.width ? 'No room to widen this part.'
          : max <= 100 ? 'Only ' + (widest - part.width) + ' source px wider fits in the room.'
          : 'Up to ' + max + '% fits in the room.'}</p>
      </>}
      {tool === 'erase' && <>
        <Range label={'Size · ' + eraseSize + ' source px'} min={3} max={30} value={eraseSize} change={setEraseSize} />
        <p className="shape-quiet">Drag to remove part of the prop or of your drawing.</p>
      </>}
      {/* Always present, so a notice is announced when it arrives. */}
      <p className="shape-note" role="status">{note}</p>
      <div className="scene-row">
        <Button disabled={!count || sending} onClick={event => {
          setOps(ops.slice(0, -1));
          setLive(false);
          focus(count > 1 ? 'Undo' : 'Brush', event);
        }}>Undo</Button>
        <Button disabled={!count || sending} onClick={event => {
          setOps([]);
          setLive(false);
          focus('Brush', event);
        }}>Reset</Button>
      </div>
      <label className="shape-check"><input type="checkbox" checked={showOriginal}
        onChange={event => setShowOriginal(event.target.checked)} />Show the original on the canvas</label>
      <p className="shape-warning">The whole prop is painted again, so small details can shift. The original is kept.</p>
      <Button {...tour('paint')} tone="primary" disabled={!count || !ready || sending} aria-busy={sending} aria-describedby="shape-why"
        onClick={() => send()}>Paint from drawing</Button>
      <p className="shape-quiet" id="shape-why">{sending ? 'Sending your drawing…' : !count ? 'Nothing is drawn yet. Change the outline first.'
        : count + (count === 1 ? ' change' : ' changes') + ' drawn. Takes about 20 seconds.'}</p>
      <div className="scene-row">
        <Button disabled={sending} onClick={save}>Save for later</Button>
        <Button tone="quiet" disabled={sending} onClick={discard}>Discard drawing</Button>
      </div>
    </div>;
  }
  return { step, open, save, finish, tell, overlay, inspector };
}
