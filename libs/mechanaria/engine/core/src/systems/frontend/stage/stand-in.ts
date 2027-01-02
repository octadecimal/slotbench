import type { Json } from "../../../contract/index.ts";
import type { Clock } from "../../clock/index.ts";
import { createStageClips, type StageMotionPlay } from "./clips/index.ts";
import type {
  Box,
  ClipFact,
  Dive,
  DrawingNode,
  Pose,
  ReelFrame,
  ReelGrid,
  ReelPart,
  Shape,
  StageElement,
  StagePart,
  SymbolClipResult,
  TallNode,
  TallState,
  SymbolNode,
  SymbolWinState,
  TextLook,
  TextNode,
} from "./contract.ts";
import { tallClip } from "./contract.ts";
import { placeReelSlot, reelBoxes, reelGrid, reelTravel } from "./grid.ts";
import { elementFinder, reelOf, removed } from "./find.ts";
import { runStage, type StageRun, type SymbolClipHost } from "./run-stage.ts";

/** An element as a box in its scene. The middle of the box is its own 0, 0. */
export type StandInElement = Box & { readonly visible?: boolean };

export interface StandInScene {
  readonly elements: Readonly<Record<string, StandInElement>>;
  readonly size?: Box;
  readonly looks?: readonly string[];
  readonly clips?: readonly ClipFact[];
  readonly idle?: Readonly<Record<string, string | null>>;
  /** Portrait places for the same elements. The opening moves and scales with its element. */
  readonly portrait?: Pick<StandInScene, "elements" | "size"> & {
    readonly reelOpening?: Box;
  };
  readonly reels?: {
    /** The element that is the reel area. */
    readonly element: string;
    readonly opening: Box;
    readonly columns: number;
    readonly rows: number;
    readonly symbols?: readonly string[];
    readonly rest?: readonly (readonly string[])[];
    readonly stripPadding?: ReelGrid["stripPadding"];
  };
  /** Optional named descendant parts per element id (such as `"reel-area": { cells: "reel-cells" }`). */
  readonly parts?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

/** A text node, a drawing node, or a symbol node, as it is now. */
export type Attached =
  | {
      readonly look: TextLook;
      readonly text: string;
      readonly scale?: number;
      readonly opacity?: number;
    }
  | { readonly shapes: readonly Shape[] }
  | {
      readonly center: { readonly x: number; readonly y: number };
      readonly symbol: string | undefined;
    }
  | {
      /** The elements whose art they are. */
      readonly tall: string;
      readonly beneath: string | undefined;
      readonly state: TallState | undefined;
    };

/** Snapshot of one part (an element or a reel) on the stand-in stage. */
export interface PartSnapshot {
  readonly rest: Box;
  readonly scene: Box;
  readonly visibleAtRest: boolean;
  readonly pose: Pose;
  readonly attached: readonly Attached[];
  readonly blur?: number;
  readonly trail?: number;
  readonly shade?: number;
}

/** Snapshot of one scene element, including its reels when it is a reel area. */
export interface ElementSnapshot extends PartSnapshot {
  readonly reels: readonly PartSnapshot[];
  readonly symbolWin?: SymbolWinState;
  readonly symbolGlowsPrepared?: true;
}

/** Snapshot of one scene on the stand-in stage. */
export interface SceneSnapshot {
  readonly look: string | null;
  readonly lifted: readonly { readonly column: number; readonly row: number }[];
  readonly elements: Readonly<Record<string, ElementSnapshot>>;
}

/** Complete snapshot of everything the stand-in stage holds at one moment. */
export interface StageSnapshot {
  readonly onStage: readonly string[];
  readonly portrait: boolean;
  readonly reducedMotion: boolean;
  readonly playing: Json;
  readonly idle: Json;
  readonly scenes: Readonly<Record<string, SceneSnapshot>>;
}

/** A stage for tests, which draws nothing and remembers everything. */
export interface StandInStage extends StageRun {
  turn(portrait: boolean): void;
  setReducedMotion(value: boolean): void;
  /** What code has attached to an element or a reel, from back to front. */
  attached(part: StagePart): readonly Attached[];
  /** How much of a row of a reel can be seen. 1 until it is faded. */
  slotOpacity(reel: StagePart, row: number): number;
  /** How far what was attached for a row has sunk, or undefined. */
  slotDive(reel: StagePart, row: number): Dive | undefined;
  /** How far a row of a reel is moved on its own, as `moveSlot` left it. */
  slotMove(
    reel: StagePart,
    row: number,
  ): { readonly down: number; readonly entering: boolean };
  /** Currently lifted symbol grid cells for a scene, in reels' order. */
  lifted(
    scene: string,
  ): readonly { readonly column: number; readonly row: number }[];
  /** Everything this stand-in stage holds at the current instant. */
  snapshot(): StageSnapshot;
  /** Every clip play sent to the motion player, in order. */
  readonly playedClips: readonly StageMotionPlay[];
}

/** Every scene is on stage from the start, unless `onStage` says which. */
export function createStandInStage(
  clock: Clock,
  scenes: Readonly<Record<string, StandInScene>>,
  onStage: readonly string[] = Object.keys(scenes),
): StandInStage {
  let symbolHost: SymbolClipHost | undefined;
  const host = () => symbolHost;
  const liftedByScene = new Map<
    string,
    Map<string, { readonly column: number; readonly row: number }>
  >();
  const built = new Map(
    Object.entries(scenes).map(([id, { elements, reels, size, parts }]) => {
      const bounds = size ?? sceneBounds(elements);
      const sceneMap = new Map<string, RecordedElement>();
      for (const [name, element] of Object.entries(elements)) {
        const namedParts = parts?.[name];
        sceneMap.set(
          name,
          new RecordedElement(
            id,
            name,
            element,
            reels,
            bounds,
            host,
            namedParts
              ? (partName) => {
                  const target = namedParts[partName];
                  return target ? sceneMap.get(target) : undefined;
                }
              : undefined,
          ),
        );
      }
      for (const element of sceneMap.values()) {
        element.playsOnOpenReels(scenes[id]!.clips);
      }
      return [id, sceneMap] as const;
    }),
  );
  const turns = Object.entries(scenes).flatMap(
    ([id, { elements, reels, portrait, size }]) => {
      if (!portrait) return [];
      const landBounds = size ?? sceneBounds(elements);
      const portBounds = portrait.size ?? sceneBounds(portrait.elements);
      const portraitReels = reels && {
        ...reels,
        opening:
          portrait.reelOpening ??
          moveWith(
            reels.opening,
            elements[reels.element],
            portrait.elements[reels.element],
          ),
      };
      return [...(built.get(id) ?? [])].map(([name, part]) => {
        const portraitPlace = portrait.elements[name];
        if (!portraitPlace) throw new Error(`"${name}" has no portrait place.`);
        const landscape = measure(elements[name]!, reels, landBounds);
        const next = measure(portraitPlace, portraitReels, portBounds);
        part.setLayoutGrids(
          landscape.grid,
          next.grid,
          portrait.reelOpening !== undefined,
        );
        return { part, landscape, next };
      });
    },
  );
  let isPortrait = false;
  let reduced = false;
  const playedClips: StageMotionPlay[] = [];
  const clips = new Map<string, readonly ClipFact[]>();
  const idle = new Map<string, Readonly<Record<string, string | null>>>();
  const grids = new Map<
    string,
    { readonly columns: number; readonly rows: number }
  >();
  for (const [id, scene] of Object.entries(scenes)) {
    if (scene.clips) clips.set(id, scene.clips);
    if (scene.idle) idle.set(id, scene.idle);
    if (scene.reels) {
      grids.set(id, {
        columns: scene.reels.columns,
        rows: scene.reels.rows,
      });
    }
  }
  const stageRun = runStage({
    element: elementFinder(built),
    clock,
    scenes: Object.keys(scenes),
    looks: new Map(
      Object.entries(scenes).map(([id, { looks }]) => [id, new Set(looks)]),
    ),
    ...(clips.size > 0 && {
      createClips: (deps) =>
        createStageClips(
          {
            clips,
            ...(idle.size > 0 && { idle }),
            ...(grids.size > 0 && { grids }),
            motion: {
              play: (_scene, _play, options) => {
                playedClips.push(options);
              },
              stop: () => {},
              step: () => {},
            },
          },
          deps,
        ),
    }),
    bindSymbolClips(nextHost) {
      symbolHost = nextHost;
    },
    setSymbolLifted(scene, position, isLifted) {
      let cells = liftedByScene.get(scene);
      if (!cells) {
        cells = new Map();
        liftedByScene.set(scene, cells);
      }
      const key = `${position.column}:${position.row}`;
      if (isLifted) cells.set(key, { ...position });
      else cells.delete(key);
    },
    onStage,
    arrange() {},
    reducedMotion: () => reduced,
    findReels: (scene) => {
      const reelsId = scenes[scene]?.reels?.element;
      return reelsId ? built.get(scene)?.get(reelsId) : undefined;
    },
  });
  const liftedOf = (scene: string) =>
    [...(liftedByScene.get(scene)?.values() ?? [])].sort(
      (a, b) => a.column - b.column || a.row - b.row,
    );
  const cloneJson = (value: Json): Json =>
    Array.isArray(value) && value.length === 0
      ? []
      : (JSON.parse(JSON.stringify(value)) as Json);
  const attachedOf = (part: RecordedPart): readonly Attached[] =>
    [...part.attached.values()].map((entry) => {
      if ("shapes" in entry) {
        return {
          shapes:
            entry.shapes.length === 0
              ? []
              : (JSON.parse(JSON.stringify(entry.shapes)) as readonly Shape[]),
        };
      }
      if ("center" in entry) {
        return { center: { ...entry.center }, symbol: entry.symbol };
      }
      if ("tall" in entry) {
        return { ...entry, state: entry.state && { ...entry.state } };
      }
      const within =
        typeof entry.look.within === "function"
          ? entry.look.within(part.rest)
          : entry.look.within;
      return {
        ...entry,
        look: {
          ...entry.look,
          ...(within !== undefined && { within: { ...within } }),
        },
      };
    });
  return {
    ...stageRun,
    setReducedMotion(next) {
      reduced = next;
    },
    playedClips,
    lifted: liftedOf,
    snapshot() {
      const scenesOnStage = stageRun.running.read("scenes");
      return {
        onStage: Array.isArray(scenesOnStage)
          ? scenesOnStage.filter((s): s is string => typeof s === "string")
          : [],
        portrait: isPortrait,
        reducedMotion: reduced,
        playing: cloneJson(stageRun.running.read("playing")),
        idle: cloneJson(stageRun.running.read("idle")),
        scenes: Object.fromEntries(
          [...built.entries()].map(([sceneId, elementsMap]) => {
            const lookValue = stageRun.running.read("look", { scene: sceneId });
            return [
              sceneId,
              {
                look: typeof lookValue === "string" ? lookValue : null,
                lifted: liftedOf(sceneId).map((c) => ({ ...c })),
                elements: Object.fromEntries(
                  [...elementsMap.entries()].map(([name, el]) => [
                    name,
                    el.snapshot(attachedOf),
                  ]),
                ),
              },
            ];
          }),
        ),
      };
    },
    turn(next) {
      if (isPortrait === next) return;
      isPortrait = next;
      for (const { part, landscape, next } of turns) {
        part.place(isPortrait ? next : landscape);
      }
      for (const { part } of turns) part.layoutChanged();
    },
    slotOpacity(reel, row) {
      if (!(reel instanceof RecordedReel)) {
        throw new Error("It is not a reel of this stage.");
      }
      return reel.slotOpacity(row);
    },
    slotDive(reel, row) {
      if (!(reel instanceof RecordedReel)) {
        throw new Error("It is not a reel of this stage.");
      }
      return reel.slotDive(row);
    },
    slotMove(reel, row) {
      if (!(reel instanceof RecordedReel)) {
        throw new Error("It is not a reel of this stage.");
      }
      return reel.slotMove(row);
    },
    attached(part) {
      if (!(part instanceof RecordedPart)) {
        throw new Error("It is not a part of this stage.");
      }
      return attachedOf(part);
    },
  };
}

class RecordedPart implements StagePart {
  rest: Box;
  scene: Box;
  readonly attached = new Map<object, Attached>();
  readonly #registeredSymbols = new Map<string, object>();
  visibleAtRest: boolean;
  #visibility: "trigger" | "module" | undefined;
  readonly #listeners = new Set<() => void>();
  readonly #symbols: ReadonlySet<string>;
  readonly #sceneId: string;
  readonly #column: number | undefined;
  readonly #rows: number | undefined;
  readonly #symbolHost: () => SymbolClipHost | undefined;
  pose: Pose;

  constructor(
    rest: Box,
    visible = true,
    symbols: ReadonlySet<string> = new Set(),
    scene: Box = rest,
    sceneId = "",
    column?: number,
    symbolHost: () => SymbolClipHost | undefined = () => undefined,
    rows?: number,
  ) {
    this.rest = rest;
    this.scene = scene;
    this.visibleAtRest = visible;
    this.#symbols = symbols;
    this.#sceneId = sceneId;
    this.#column = column;
    this.#rows = rows;
    this.#symbolHost = symbolHost;
    this.pose = { x: 0, y: 0, opacity: 1, visible };
  }
  move(x: number, y: number) {
    this.pose = { ...this.pose, x, y };
  }
  fade(opacity: number) {
    this.pose = { ...this.pose, opacity };
  }
  onLayout(listener: () => void) {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
  layoutChanged() {
    // A copy, so that a listener that leaves and joins again is not told forever.
    for (const listener of [...this.#listeners]) {
      if (this.#listeners.has(listener)) listener();
    }
  }
  #shade = 1;
  show(visible: boolean, byTrigger = false) {
    this.#visibility = byTrigger ? "trigger" : "module";
    this.pose = { ...this.pose, visible };
  }
  shade(brightness: number) {
    this.#shade = Math.min(1, Math.max(0, brightness));
  }
  resetVisibility() {
    if (this.#visibility !== "trigger") return;
    this.#visibility = undefined;
    this.pose = { ...this.pose, visible: this.visibleAtRest };
  }
  setRest(rest: Box, visible: boolean, scene: Box = rest) {
    this.rest = rest;
    this.scene = scene;
    this.visibleAtRest = visible;
    if (!this.#visibility) this.pose = { ...this.pose, visible };
  }
  attachText(look: TextLook): TextNode {
    let words = "";
    let factor = 1;
    let opacity = 1;
    const entry = () => ({
      look,
      text: words,
      ...(factor !== 1 && { scale: factor }),
      ...(opacity !== 1 && { opacity }),
    });
    const { set, remove } = this.#attach("text", entry());
    const update = () => set(entry());
    return {
      write: (text) => {
        words = text;
        update();
      },
      scale: (next) => {
        factor = next;
        update();
      },
      fade: (next) => {
        opacity = next;
        update();
      },
      maxScale: (words, room) => {
        const box =
          typeof look.within === "function"
            ? look.within(this.rest)
            : (look.within ?? this.rest);
        const estWidth = Math.max(1, words.length * look.size * 0.6);
        const estHeight = Math.max(1, look.size);
        const fitScale = Math.min(
          1,
          box.width / estWidth,
          box.height / estHeight,
        );
        const maxW =
          typeof room === "object" && room.width !== undefined
            ? Math.min(box.width, room.width)
            : box.width;
        const limits = [maxW / estWidth];
        if (typeof room === "number") {
          limits.push(room / estHeight);
        } else if (room) {
          if (room.above !== undefined)
            limits.push(room.above / (estHeight / 2));
          if (room.below !== undefined)
            limits.push(room.below / (estHeight / 2));
          if (room.above === undefined && room.below === undefined) {
            limits.push(box.height / estHeight);
          }
        } else {
          limits.push(box.height / estHeight);
        }
        const allowed = Math.min(...limits);
        return fitScale > 0 ? Math.max(1, allowed / fitScale) : 1;
      },
      remove,
    };
  }
  attachDrawing(): DrawingNode {
    const { set, remove } = this.#attach("drawing", { shapes: [] });
    return { draw: (shapes) => set({ shapes }), remove };
  }
  attachSymbol(
    center: { readonly x: number; readonly y: number },
    row?: number,
  ): SymbolNode {
    const attachedRest = this.rest;
    const currentCenter = () =>
      row === undefined ||
      this.#rows === undefined ||
      attachedRest === this.rest
        ? center
        : placeReelSlot(center, row, this.#rows, attachedRest, this.rest);
    const entry = (symbol: string | undefined) => ({
      get center() {
        return currentCenter();
      },
      symbol,
    });
    const { set, remove, isAlive } = this.#attach("symbol", entry(undefined));
    let shown: string | undefined;
    const position =
      this.#column !== undefined &&
      row !== undefined &&
      Number.isInteger(row) &&
      row >= 0 &&
      (this.#rows === undefined || row < this.#rows)
        ? { column: this.#column, row }
        : undefined;
    const slotKey = position ? `${position.column}:${position.row}` : undefined;
    const slotToken = slotKey ? {} : undefined;
    if (slotKey && slotToken) this.#registeredSymbols.set(slotKey, slotToken);
    return {
      show: (symbol) => {
        if (symbol !== undefined && !this.#symbols.has(symbol)) {
          throw new Error(`The scene has no picture for symbol "${symbol}".`);
        }
        shown = symbol;
        set(entry(symbol));
      },
      playClip: (clip, options) => {
        if (!isAlive()) throw removed("symbol");
        const host = this.#symbolHost();
        if (!position) {
          const problem = "Only symbols in the shown grid can play clips.";
          if (host) {
            return Promise.resolve(
              host.endSymbolClip({
                scene: this.#sceneId,
                clip,
                symbol: shown ?? null,
                position: null,
                reason: "refused",
                problem,
              }),
            );
          }
          return Promise.resolve({
            clip,
            subject: {
              kind: "symbol",
              scene: this.#sceneId,
              symbol: shown ?? null,
            },
            position: null,
            play: 0,
            reason: "refused",
            problem,
          });
        }
        if (!host) {
          return Promise.resolve({
            clip,
            subject: {
              kind: "symbol",
              scene: this.#sceneId,
              symbol: shown ?? null,
            },
            position,
            play: 0,
            reason: "missing",
            problem: "Stage clip runner is not connected.",
          });
        }
        return host.playSymbolClip({
          scene: this.#sceneId,
          symbol: shown ?? null,
          position,
          clip,
          ...(options?.blend !== undefined && { blend: options.blend }),
          ...(options?.strength !== undefined && {
            strength: options.strength,
          }),
          ...(options?.dedupe && { dedupe: true }),
          ...(options?.onStarted && { onStarted: options.onStarted }),
          ...(options?.onMarker && { onMarker: options.onMarker }),
        });
      },
      stopClips: (clip, options) => {
        if (!isAlive() || !position) return;
        this.#symbolHost()?.stopSymbolClips(
          this.#sceneId,
          position,
          clip,
          options?.cut,
        );
      },
      remove: () => {
        if (!isAlive()) return;
        if (
          position &&
          slotKey &&
          this.#registeredSymbols.get(slotKey) === slotToken
        ) {
          this.#registeredSymbols.delete(slotKey);
          this.#symbolHost()?.stopSymbolClips(
            this.#sceneId,
            position,
            undefined,
            true,
          );
        }
        remove();
      },
    };
  }
  partSnapshot(
    attachedOf: (part: RecordedPart) => readonly Attached[],
  ): PartSnapshot {
    return {
      rest: { ...this.rest },
      scene: { ...this.scene },
      visibleAtRest: this.visibleAtRest,
      pose: { ...this.pose },
      attached: attachedOf(this),
      ...(this.#shade < 1 && { shade: this.#shade }),
    };
  }
  protected attachNode(what: "tall picture", start: Attached) {
    return this.#attach(what, start);
  }
  #attach(
    what: "text" | "drawing" | "symbol" | "tall picture",
    start: Attached,
  ) {
    const node = {};
    this.attached.set(node, start);
    return {
      isAlive: () => this.attached.has(node),
      set: (now: Attached) => {
        if (!this.attached.has(node)) throw removed(what);
        this.attached.set(node, now);
      },
      remove: () => void this.attached.delete(node),
    };
  }
}

class RecordedReel extends RecordedPart implements ReelPart {
  readonly #travel = reelTravel(
    (x, y) => super.move(x, y),
    () => this.rest.height,
  );
  override setRest(rest: Box, visible: boolean, scene?: Box) {
    const height = this.rest.height;
    super.setRest(rest, visible, scene);
    if (height !== rest.height) this.#travel.relayout();
  }
  #blur = 0;
  #trail = 0;
  readonly #slots = new Map<number, number>();
  #tall: (() => TallState | undefined) | undefined;
  /** The clips of the scene, which the elements of an open reel may have. */
  clips: readonly ClipFact[] | undefined;
  attachTall(picture: StageElement, beneath?: StageElement): TallNode {
    const start = {
      tall: nameOf(picture),
      beneath: beneath && nameOf(beneath),
      state: undefined,
    };
    let state: TallState | undefined;
    const { set, remove } = this.attachNode("tall picture", start);
    this.#tall = () => state;
    return {
      clips: (row) => {
        const found = tallClip(this.clips, start.tall, row);
        const under =
          start.beneath === undefined
            ? undefined
            : tallClip(this.clips, start.beneath, row);
        return {
          ...(found && { picture: found }),
          ...(under && { beneath: under }),
        };
      },
      show: (next) => {
        state = next && { ...next };
        set({ ...start, state });
      },
      remove: () => {
        state = undefined;
        remove();
      },
    };
  }
  get isOpen() {
    return this.#tall?.() !== undefined;
  }
  readonly #dives = new Map<number, Dive>();
  fadeSlot(row: number, opacity: number, dive?: Dive) {
    this.#slots.set(row, opacity);
    if (dive) this.#dives.set(row, dive);
    else this.#dives.delete(row);
  }
  slotDive(row: number) {
    return this.#dives.get(row);
  }
  readonly #moves = new Map<number, { down: number; entering: boolean }>();
  moveSlot(row: number, down: number, entering = false) {
    this.#moves.set(row, { down, entering: down !== 0 && entering });
  }
  slotMove(row: number) {
    return this.#moves.get(row) ?? { down: 0, entering: false };
  }
  readonly #drops = new Set<
    (column: readonly (string | null)[]) => void
  >();
  drop(column: readonly (string | null)[]) {
    for (const listener of this.#drops) listener(column);
  }
  onDrop(
    listener: (column: readonly (string | null)[]) => void,
  ) {
    this.#drops.add(listener);
    return () => void this.#drops.delete(listener);
  }
  slotOpacity(row: number) {
    return this.#slots.get(row) ?? 1;
  }
  override move(x: number, y: number) {
    this.#blur = 0;
    this.#trail = 0;
    this.#travel.move(x, y);
  }
  roll(y: number, frame?: ReelFrame) {
    this.#blur = frame && !frame.settled ? (frame.blur ?? 0) : 0;
    this.#trail = frame && !frame.settled ? (frame.trail ?? 0) : 0;
    this.#travel.roll(y, frame);
  }
  readonly onRoll = this.#travel.onRoll;
  override partSnapshot(
    attachedOf: (part: RecordedPart) => readonly Attached[],
  ): PartSnapshot {
    const base = super.partSnapshot(attachedOf);
    return {
      ...base,
      ...(this.#blur > 0 && { blur: this.#blur }),
      ...(this.#trail > 0 && { trail: this.#trail }),
    };
  }
}

class RecordedElement extends RecordedPart implements StageElement {
  grid: ReelGrid;
  layoutGrids: readonly ReelGrid[];
  #scalesRows = false;
  #displayGrid: ReelGrid;
  readonly #sceneId: string;
  readonly #name: string;
  readonly #reels: readonly RecordedReel[];
  readonly #symbolHost: () => SymbolClipHost | undefined;
  readonly #part: ((name: string) => StagePart | undefined) | undefined;
  #symbolWin: SymbolWinState | undefined;
  #symbolGlowsPrepared = false;

  constructor(
    sceneId: string,
    name: string,
    element: StandInElement,
    reels: StandInScene["reels"],
    bounds: Box,
    symbolHost: () => SymbolClipHost | undefined,
    part?: (name: string) => StagePart | undefined,
  ) {
    const { rest, grid, visible, scene } = measure(element, reels, bounds);
    super(rest, visible, grid.symbols, scene, sceneId, undefined, symbolHost);
    this.#sceneId = sceneId;
    this.#name = name;
    this.#symbolHost = symbolHost;
    this.#part = part;
    this.grid = grid;
    this.layoutGrids = [grid];
    this.#displayGrid = grid;
    this.#reels =
      reels?.element === name
        ? reelBoxes(this.grid).map(
            (box, column) =>
              new RecordedReel(
                box,
                true,
                grid.symbols,
                scene,
                sceneId,
                column,
                symbolHost,
                grid.rows,
              ),
          )
        : [];
  }
  part(name: string) {
    return this.#part?.(name);
  }
  playsOnOpenReels(clips: readonly ClipFact[] | undefined) {
    for (const reel of this.#reels) reel.clips = clips;
  }
  get name() {
    return this.#name;
  }
  sceneCenter(pose: { readonly x: number; readonly y: number } = this.pose) {
    return { x: -this.scene.x + pose.x, y: -this.scene.y + pose.y };
  }
  openReels() {
    return this.#reels.flatMap((reel, column) => (reel.isOpen ? [column] : []));
  }
  setSymbolWin(state: SymbolWinState | undefined) {
    this.#symbolWin = state
      ? {
          ...state,
          winners: state.winners.map((w) => ({ ...w })),
        }
      : undefined;
  }
  prepareSymbolGlows() {
    this.#symbolGlowsPrepared = true;
  }
  endSymbolClip(request: {
    readonly clip: string;
    readonly symbol: string | null;
    readonly position: Json;
    readonly reason: "missing" | "refused";
    readonly problem: string;
  }): SymbolClipResult {
    const host = this.#symbolHost();
    if (host) return host.endSymbolClip({ scene: this.#sceneId, ...request });
    return {
      clip: request.clip,
      subject: {
        kind: "symbol",
        scene: this.#sceneId,
        symbol: request.symbol,
      },
      position: request.position,
      play: 0,
      reason: request.reason,
      problem: request.problem,
    };
  }
  stopSymbolClips(options: {
    readonly columns: readonly number[];
    readonly cut?: boolean;
  }) {
    this.#symbolHost()?.stopSymbolClips(
      this.#sceneId,
      { columns: options.columns },
      undefined,
      options.cut,
    );
  }
  setLayoutGrids(landscape: ReelGrid, portrait: ReelGrid, scalesRows: boolean) {
    this.#scalesRows = scalesRows;
    if (scalesRows || this.#reels.length === 0) {
      this.layoutGrids = [landscape, portrait];
    }
  }
  place({ rest, grid, visible, scene }: ReturnType<typeof measure>) {
    this.#displayGrid = grid;
    if (this.#scalesRows && this.#reels.length > 0) {
      this.grid = grid;
      this.setRest(rest, visible, scene);
      for (const [column, box] of reelBoxes(grid).entries()) {
        this.#reels[column]!.setRest(box, visible, scene);
      }
      return;
    }
    if (!this.#reels.length) this.grid = grid;
    this.setRest(this.#reels.length ? this.rest : rest, visible, scene);
    for (const reel of this.#reels) reel.setRest(reel.rest, visible, scene);
  }
  cellCenter(column: number, row: number) {
    const cell = this.#displayGrid.cells[column]?.[row];
    if (!cell) {
      throw new Error(
        `Reel cell (${column}, ${row}) is outside the reels of "${this.#sceneId}".`,
      );
    }
    return {
      x: -this.scene.x + this.pose.x + cell.x + cell.width / 2,
      y: -this.scene.y + this.pose.y + cell.y + cell.height / 2,
    };
  }
  override layoutChanged() {
    super.layoutChanged();
    for (const reel of this.#reels) reel.layoutChanged();
  }
  snapshot(
    attachedOf: (part: RecordedPart) => readonly Attached[],
  ): ElementSnapshot {
    return {
      ...this.partSnapshot(attachedOf),
      reels: this.#reels.map((reel) => reel.partSnapshot(attachedOf)),
      ...(this.#symbolWin !== undefined && {
        symbolWin: {
          ...this.#symbolWin,
          winners: this.#symbolWin.winners.map((w) => ({ ...w })),
        },
      }),
      ...(this.#symbolGlowsPrepared && { symbolGlowsPrepared: true as const }),
    };
  }
  reel(column: number) {
    return reelOf(this.#name, this.#reels, column);
  }
}

function nameOf(element: StageElement) {
  if (element instanceof RecordedElement) return element.name;
  throw new Error("It is not an element of this stage.");
}

/** Where a box is after the element that it lies on went from one place to another. */
function moveWith(box: Box, from?: Box, to?: Box): Box {
  if (!from || !to) return box;
  const across = to.width / from.width;
  const down = to.height / from.height;
  return {
    x: to.x + (box.x - from.x) * across,
    y: to.y + (box.y - from.y) * down,
    width: box.width * across,
    height: box.height * down,
  };
}

function sceneBounds(elements: Readonly<Record<string, StandInElement>>): Box {
  const boxes = Object.values(elements);
  if (boxes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const left = Math.min(...boxes.map((b) => b.x));
  const top = Math.min(...boxes.map((b) => b.y));
  const right = Math.max(...boxes.map((b) => b.x + b.width));
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: left, y: top, width: right - left, height: bottom - top };
}

function measure(
  { x, y, width, height, visible = true }: StandInElement,
  reels: StandInScene["reels"],
  bounds: Box,
) {
  const { opening, columns, rows, symbols, rest } = reels ?? {
    opening: { x: 0, y: 0, width: 0, height: 0 },
    columns: 0,
    rows: 0,
    symbols: undefined,
    rest: undefined,
  };
  return {
    visible,
    rest: { x: -width / 2, y: -height / 2, width, height },
    scene: {
      x: bounds.x - x - width / 2,
      y: bounds.y - y - height / 2,
      width: bounds.width,
      height: bounds.height,
    },
    grid: {
      ...reelGrid(
        {
          ...opening,
          x: opening.x - x - width / 2,
          y: opening.y - y - height / 2,
        },
        columns,
        rows,
        new Set(symbols),
        rest,
      ),
      ...(reels?.stripPadding && { stripPadding: reels.stripPadding }),
    },
  };
}
