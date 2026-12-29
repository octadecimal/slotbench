import {
  type Json,
  type Library,
  type ReferenceTarget,
} from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import {
  blocksOf,
  orchestrationsIn,
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
} from "mechanaria-engine-core/graph";
import type { MathFacts } from "mechanaria-engine-core/math";
import { formatMoney } from "mechanaria-engine-core/money";
import { clock } from "mechanaria-engine-core/systems/clock";
import { assets } from "mechanaria-engine-core/systems/frontend/assets";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { input } from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import {
  stage,
  type Attached,
  type Box,
  type ElementSnapshot,
  type Shape,
  type StageMotionPlay,
  type StageSnapshot,
} from "mechanaria-engine-core/systems/frontend/stage";
import { toMinorUnits, type RecordedRound } from "mechanaria-engine-core/wire";
import type { Scene } from "mechanaria-engine-frontend/scene";
import { scenesOf } from "./game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "./headless-game.ts";
import { registry } from "./registry.ts";
import { makeLossFrom, scaleRound } from "./scale-round.ts";

export interface CelebrationCheckInput {
  readonly game: Game;
  readonly scene: Scene;
  readonly facts: MathFacts;
  readonly rounds: ReadonlyMap<string, RecordedRound>;
  readonly math?: { readonly rounds: readonly RecordedRound[] };
  readonly extraLibraries?: readonly Library[];
}

const refKey = (ref: ReferenceTarget | undefined) =>
  ref && "scene" in ref ? `${ref.scene}.${ref.element}` : undefined;

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (
    typeof a !== "object" ||
    typeof b !== "object" ||
    a === null ||
    b === null
  ) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
      return false;
    return a.every((v, i) => sameValue(v, b[i]));
  }
  const aRec = a as Readonly<Record<string, unknown>>;
  const bRec = b as Readonly<Record<string, unknown>>;
  const aKeys = Object.keys(aRec).filter((k) => aRec[k] !== undefined);
  const bKeys = Object.keys(bRec).filter((k) => bRec[k] !== undefined);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => sameValue(aRec[k], bRec[k]));
}

const near = (a: number, b: number, eps = 1e-3) => Math.abs(a - b) <= eps;

const betLevelsOf = (game: Game): string[] => {
  const op = game.backend.children["operator"];
  const raw = op && "settings" in op ? op.settings["betLevels"] : undefined;
  return typeof raw === "string"
    ? raw.split(/\s+/).filter(Boolean)
    : ["100", "200", "500", "1000"];
};

interface ResolvedParts {
  readonly reelsCellsByScene: ReadonlyMap<string, string>;
  readonly highlightElements: ReadonlySet<string>;
  readonly winReadoutElements: ReadonlySet<string>;
  readonly balanceReadoutElements: ReadonlySet<string>;
  readonly buttonElements: ReadonlySet<string>;
  readonly spinButton: { readonly scene: string; readonly element: string };
  readonly extraRules: readonly string[];
}

function inspectResolved(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  libraries: readonly Library[],
): ResolvedParts {
  const { top } = resolveGraph(
    game,
    "frontend",
    {
      libraries,
      systems: [stage, assets, audio, input, network, clock].map(
        ({ descriptor }) => descriptor,
      ),
      engineFields,
    },
    scenes,
  );
  const reelsCellsByScene = new Map<string, string>();
  const highlightElements = new Set<string>();
  const winReadoutElements = new Set<string>();
  const balanceReadoutElements = new Set<string>();
  const buttonElements = new Set<string>();
  const extraRules = new Set<string>();
  let spinButton: { scene: string; element: string } | undefined;
  let fallbackButton: { scene: string; element: string } | undefined;

  const add = (set: Set<string>, ref: ReferenceTarget | undefined) => {
    const k = refKey(ref);
    if (k) set.add(k);
  };
  const visit = (mod: ResolvedModule, parent: ResolvedGroup) => {
    const lib = mod.library.descriptor.name;
    if (lib === "mechanaria-reels-frontend") {
      const cells = mod.references["cells"] ?? mod.references["root"];
      if (cells && "scene" in cells)
        reelsCellsByScene.set(cells.scene, cells.element);
    } else if (lib === "mechanaria-win-highlight-frontend") {
      add(highlightElements, mod.references["cells"] ?? mod.references["root"]);
    } else if (lib === "mechanaria-counter-frontend") {
      add(
        winReadoutElements,
        mod.references["value"] ?? mod.references["root"],
      );
    } else if (
      lib === "mechanaria-label-frontend" &&
      mod.settings["format"] !== "none" &&
      mod.settings["shows"] === "shown.balance"
    ) {
      add(
        balanceReadoutElements,
        mod.references["value"] ?? mod.references["root"],
      );
    } else if (lib === "mechanaria-button-frontend") {
      const rootRef = mod.references["root"];
      add(buttonElements, rootRef);
      add(buttonElements, mod.references["face"]);
      if (rootRef && "scene" in rootRef) {
        const name = Object.entries(parent.children).find(
          ([, c]) => c === mod,
        )?.[0];
        const requestsRound = orchestrationsIn(parent).some(
          (e) =>
            e.group === parent &&
            e.orchestration.on !== undefined &&
            "target" in e.orchestration.on &&
            e.orchestration.on.target === name &&
            e.orchestration.on.event === "pressed" &&
            blocksOf(e).some(
              ({ block }) =>
                block.block === "call" &&
                block.target === "network" &&
                block.trigger === "requestRound",
            ),
        );
        if (requestsRound)
          spinButton = { scene: rootRef.scene, element: rootRef.element };
        else if (!fallbackButton && mod.settings["step"] === "none")
          fallbackButton = { scene: rootRef.scene, element: rootRef.element };
      }
    }
  };
  const walk = (group: ResolvedGroup) => {
    for (const child of Object.values(group.children)) {
      if ("library" in child) visit(child, group);
      else walk(child);
    }
  };
  walk(top);

  for (const orch of orchestrationsIn(top)) {
    for (const { block } of blocksOf(orch)) {
      if (block.block !== "if" || block.condition.is !== "equal") continue;
      for (const [a, b] of [
        [block.condition.left, block.condition.right],
        [block.condition.right, block.condition.left],
      ] as const) {
        if (
          "from" in a &&
          a.from.endsWith(".ruleId") &&
          "value" in b &&
          typeof b.value === "string"
        ) {
          extraRules.add(b.value);
        }
      }
    }
  }
  const firstScene = game.stage[0] ?? Object.keys(scenes)[0] ?? "";
  return {
    reelsCellsByScene,
    highlightElements,
    winReadoutElements,
    balanceReadoutElements,
    buttonElements,
    spinButton: spinButton ??
      fallbackButton ?? { scene: firstScene, element: "spin-button" },
    extraRules: [...extraRules],
  };
}

interface RepresentativeRound {
  readonly label: string;
  readonly combo: string;
  readonly round: RecordedRound;
  readonly overrideRuleId?: string;
}

function selectRepresentativeRounds(
  pool: readonly RecordedRound[],
  extraRules: readonly string[],
): RepresentativeRound[] {
  const winning = pool.filter(
    (r) =>
      r.total !== "0" &&
      r.events.some((e) => e.payload.kind === "award-applied"),
  );
  if (winning.length === 0) return [];
  const chosen: RepresentativeRound[] = [];
  const seenCombos = new Set<string>();
  const seenRuleSymbol = new Set<string>();
  const seenRuleLine = new Set<string>();
  const seenRules = new Set<string>();

  for (const round of winning) {
    const ev = round.events.find(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    if (!ev || ev.payload.kind !== "win-rules-evaluated") continue;
    const accepted = ev.payload.candidates.filter(
      (c) => c.disposition === "accepted",
    );
    if (accepted.length === 0) continue;
    const combo = accepted
      .map((c) => c.ruleId)
      .sort()
      .join("+");
    const symPairs = accepted.map((c) => `${c.ruleId}:${c.symbolId}`);
    const linePairs = accepted.map((c) => `${c.ruleId}:${c.lineId ?? ""}`);
    const isNewCombo = !seenCombos.has(combo);
    const newSym = symPairs.find((p) => !seenRuleSymbol.has(p));
    const newLine = linePairs.find((p) => !seenRuleLine.has(p));
    if (isNewCombo || newSym || newLine) {
      seenCombos.add(combo);
      for (const p of symPairs) seenRuleSymbol.add(p);
      for (const p of linePairs) seenRuleLine.add(p);
      for (const c of accepted) seenRules.add(c.ruleId);
      chosen.push({
        label: isNewCombo
          ? `${combo} (${accepted[0]!.symbolId})`
          : (newLine ?? newSym!),
        combo,
        round,
      });
    }
  }
  for (const ruleId of extraRules) {
    if (!seenRules.has(ruleId)) {
      chosen.push({
        label: ruleId,
        combo: ruleId,
        round: winning[0]!,
        overrideRuleId: ruleId,
      });
    }
  }
  return chosen;
}

const clipKey = ({ clip, subject, position }: StageMotionPlay) => {
  const pos = position ? `@${position.column},${position.row}` : "";
  if (subject.kind === "symbol") return `${clip} [symbol:${subject.id}${pos}]`;
  if (subject.kind === "element")
    return `${clip} [element:${subject.id}${pos}]`;
  return `${clip} [scene${pos}]`;
};

function diffMultiset(a: readonly string[], b: readonly string[]) {
  const counts = new Map<string, number>();
  for (const item of b) counts.set(item, (counts.get(item) ?? 0) + 1);
  const onlyA: string[] = [];
  for (const item of a) {
    const n = counts.get(item) ?? 0;
    if (n > 0) counts.set(item, n - 1);
    else onlyA.push(item);
  }
  const onlyB: string[] = [];
  for (const [item, n] of counts) {
    for (let i = 0; i < n; i++) onlyB.push(item);
  }
  return { onlyA, onlyB };
}

interface ExpectedCellBox {
  readonly cellKey: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly corner: number;
  readonly lineWidth: number;
}

function expectedPlainBox(cellKey: string, cell: Box): ExpectedCellBox {
  const lw = Math.min(cell.width, cell.height) * 0.05;
  return {
    cellKey,
    x: cell.x + lw,
    y: cell.y + lw,
    width: cell.width - 2 * lw,
    height: cell.height - 2 * lw,
    corner: 2 * lw,
    lineWidth: lw,
  };
}

function plainBoxFault(
  shape: Shape,
  expectedCells: readonly ExpectedCellBox[],
): { fault: string } | { cellKey: string; color: string; opacity: number } {
  if (shape.shape !== "rectangle") return { fault: `shape "${shape.shape}"` };
  if (shape.fill !== undefined) return { fault: "fill" };
  if (typeof shape.line !== "string")
    return { fault: "gradient or missing line" };
  if (shape.blend !== undefined && shape.blend !== "normal")
    return { fault: `blend "${shape.blend}"` };
  if (shape.shadow !== undefined) return { fault: "shadow" };
  if (shape.openings !== undefined) return { fault: "openings" };
  if (shape.dash !== undefined) return { fault: "dash" };
  if (shape.clip !== undefined) return { fault: "clip" };
  const match = expectedCells.find(
    (c) =>
      near(shape.x, c.x) &&
      near(shape.y, c.y) &&
      near(shape.width, c.width) &&
      near(shape.height, c.height) &&
      near(shape.corner ?? 0, c.corner) &&
      near(shape.lineWidth ?? 0, c.lineWidth),
  );
  if (!match) {
    return {
      fault: `box geometry (${shape.width}x${shape.height}, lineWidth=${shape.lineWidth ?? 0}) does not match any winning cell`,
    };
  }
  return {
    cellKey: match.cellKey,
    color: shape.line,
    opacity: shape.opacity ?? 1,
  };
}

type BoxPhase =
  | "rising"
  | "standing"
  | "dimming"
  | "dimmed"
  | "restoring"
  | "held"
  | "leaving";

interface BoxTrack {
  readonly firstAtMs: number;
  readonly cellsSeenAtStart: number;
  lastOpacity: number;
  phase: BoxPhase;
}

function checkBoxOpacityStep(
  track: BoxTrack,
  op: number,
  atMs: number,
  isIdle: boolean,
  multiLine: boolean,
  cellsDrawn: number,
  totalCells: number,
): string | undefined {
  const eps = 1e-6;
  if (op < -eps || op > 1 + eps) return `box opacity ${op} outside [0, 1]`;
  const prev = track.lastOpacity;
  const delta = op - prev;
  track.lastOpacity = op;
  if (isIdle) {
    track.phase = "leaving";
    return delta > eps
      ? `box opacity rose while leaving (${prev} -> ${op})`
      : undefined;
  }
  if (track.phase === "rising") {
    if (delta > eps) {
      if (atMs - track.firstAtMs > 160)
        return `box faded in past 160 ms (${atMs - track.firstAtMs} ms)`;
      if (op >= 1 - eps) track.phase = "standing";
      return undefined;
    }
    if (delta < -eps) {
      if (!multiLine || cellsDrawn <= track.cellsSeenAtStart)
        return `box pulsed while rising (${prev} -> ${op})`;
      if (op < 0.55 - eps) return `box dimmed below 0.55 (${op})`;
      track.phase = "dimming";
      return undefined;
    }
    if (op >= 1 - eps) track.phase = "standing";
    return undefined;
  }
  if (!multiLine) {
    return Math.abs(op - 1) > eps || Math.abs(delta) > eps
      ? `single-line box pulsed while standing (${prev} -> ${op})`
      : undefined;
  }
  if (track.phase === "standing") {
    if (Math.abs(delta) <= eps) return undefined;
    if (delta > eps || cellsDrawn <= track.cellsSeenAtStart)
      return `multi-line box pulsed while standing (${prev} -> ${op})`;
    if (op < 0.55 - eps) return `box dimmed below 0.55 (${op})`;
    track.phase = "dimming";
    return undefined;
  }
  if (track.phase === "dimming" || track.phase === "dimmed") {
    if (delta < -eps) {
      if (track.phase === "dimmed")
        return `multi-line box pulsed (${prev} -> ${op})`;
      return op < 0.55 - eps ? `box dimmed below 0.55 (${op})` : undefined;
    }
    if (Math.abs(delta) <= eps) {
      track.phase = "dimmed";
      return undefined;
    }
    if (cellsDrawn < totalCells)
      return `multi-line box pulsed before all lines stood (${prev} -> ${op})`;
    track.phase = op >= 1 - eps ? "held" : "restoring";
    return undefined;
  }
  if (track.phase === "restoring") {
    if (delta < -eps)
      return `multi-line box pulsed after restoring (${prev} -> ${op})`;
    if (Math.abs(delta) <= eps || op >= 1 - eps) track.phase = "held";
    return undefined;
  }
  return Math.abs(delta) > eps
    ? `multi-line box pulsed while held (${prev} -> ${op})`
    : undefined;
}

interface RecordedStep {
  readonly phase: "spin" | "win";
  readonly atMs: number;
  readonly lifecycle: Json;
  readonly snapshot: StageSnapshot;
  readonly clips: readonly string[];
  readonly sounds: readonly string[];
  readonly playingSounds: readonly string[];
}

interface RunResult {
  readonly restSnapshot: StageSnapshot;
  readonly spinSteps: readonly RecordedStep[];
  readonly winSteps: readonly RecordedStep[];
  readonly failures: readonly unknown[];
  readonly idleAtMs: number | undefined;
  readonly lifecycle: Json;
  readonly settledWin: Json;
  readonly shownWin: Json;
  readonly settledBalance: Json;
  readonly shownBalance: Json;
  readonly prePayBalance: string;
  readonly postPayBalance: string;
  readonly formattedWin: string;
  readonly highlightGrids: ReadonlyMap<string, readonly (readonly Box[])[]>;
  readonly preludeLiftedBeforeSkip: boolean;
}

async function runSingleRound(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  parts: ResolvedParts,
  libraries: readonly Library[],
  round: RecordedRound,
  minWinSteps?: number,
  prelude?: { readonly round: RecordedRound; readonly skipEarly?: boolean },
): Promise<RunResult> {
  const betLevels = betLevelsOf(game);
  const defaultBet = betLevels[0] ?? "100";
  const session = {
    sessionId: "a".repeat(32),
    balance: "100000",
    currency: "EUR",
    language: "en",
    rules: { betLevels, minimumSpinMs: 0, autoplay: false, turbo: false },
  };
  const roundQueue = prelude ? [prelude.round, round] : [round];
  let roundCursor = 0;
  let runningBalance = 100_000n;

  const { network, engine, input, audio, stage, clock, failures, read } =
    openHeadlessGame({
      game,
      scenes,
      libraries,
      reelsCellsByScene: parts.reelsCellsByScene,
      post: (path, message) => {
        if (path === "/api/session") return Promise.resolve(session);
        const req = message as Readonly<Record<string, unknown>>;
        const actualBet =
          typeof req["bet"] === "string" ? req["bet"] : defaultBet;
        const served =
          roundQueue[Math.min(roundCursor++, roundQueue.length - 1)]!;
        const actualWin =
          toMinorUnits(served.total, actualBet, served.wager) ?? "0";
        runningBalance = runningBalance - BigInt(actualBet) + BigInt(actualWin);
        return Promise.resolve({
          outcome: "settled",
          requestId:
            typeof req["requestId"] === "string" ? req["requestId"] : "",
          bet: actualBet,
          balance: String(runningBalance),
          round: served,
        });
      },
    });

  const stepUntil = async (max: number, stop: () => boolean) => {
    for (let i = 0; i < max; i++) {
      await settleMicrotasks(24);
      if (stop()) return;
      clock.advance(16);
    }
  };

  network.start(engine);
  await stepUntil(100, () => read("lifecycle") === "idle");
  const restSnapshot = stage.snapshot();
  const highlightGrids = new Map<string, readonly (readonly Box[])[]>();
  for (const key of parts.highlightElements) {
    const dot = key.indexOf(".");
    if (dot >= 0) {
      highlightGrids.set(
        key,
        stage.system.element({
          scene: key.slice(0, dot),
          element: key.slice(dot + 1),
        }).grid.cells,
      );
    }
  }

  let preludeLiftedBeforeSkip = false;
  if (prelude) {
    const idxOf = (kind: string) =>
      prelude.round.events.findIndex((e) => e.payload.kind === kind);
    const preTarget =
      idxOf("award-applied") >= 0
        ? idxOf("award-applied")
        : idxOf("win-rules-evaluated");
    const hasNonLand = Object.values(scenes).some((s) =>
      s.clips?.some((c) => c.subject.kind === "symbol" && c.name !== "land"),
    );
    input.press(parts.spinButton);
    await stepUntil(200, () => read("lifecycle") === "presenting");
    if (prelude.skipEarly) {
      await stepUntil(
        200,
        () =>
          read("lifecycle") !== "presenting" ||
          (read("round.cursor") as number) >= idxOf("grid-revealed"),
      );
    } else {
      await stepUntil(500, () => {
        if (read("lifecycle") !== "presenting") return true;
        const liftedNow = game.stage.some((id) => stage.lifted(id).length > 0);
        if (
          (read("round.cursor") as number) >= preTarget &&
          (!hasNonLand || liftedNow)
        ) {
          preludeLiftedBeforeSkip = liftedNow;
          return true;
        }
        return false;
      });
    }
    if (read("lifecycle") === "presenting") input.press(parts.spinButton);
    await stepUntil(500, () => read("lifecycle") === "idle");
  }

  const startBalance = runningBalance;
  const winMinor = toMinorUnits(round.total, defaultBet, round.wager) ?? "0";
  const fmt = { currency: session.currency, language: session.language };
  const prePayBalance = formatMoney(
    String(startBalance - BigInt(defaultBet)),
    fmt,
  );
  const postPayBalance = formatMoney(
    String(startBalance - BigInt(defaultBet) + BigInt(winMinor)),
    fmt,
  );

  // Set markers BEFORE pressing spin so nothing at spin or last-reel-stop is missed.
  let lastClip = stage.playedClips.length;
  let lastSound = audio.started().length;
  input.press(parts.spinButton);
  await stepUntil(200, () => read("lifecycle") === "presenting");

  const winEvalIndex = round.events.findIndex(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const spinSteps: RecordedStep[] = [];
  const winSteps: RecordedStep[] = [];
  const recordStep = (phase: "spin" | "win", atMs: number) => {
    const step: RecordedStep = {
      phase,
      atMs,
      lifecycle: read("lifecycle"),
      snapshot: stage.snapshot(),
      clips: stage.playedClips.slice(lastClip).map(clipKey),
      sounds: audio.started().slice(lastSound),
      playingSounds: [...audio.playing()],
    };
    lastClip = stage.playedClips.length;
    lastSound = audio.started().length;
    (phase === "spin" ? spinSteps : winSteps).push(step);
    return step;
  };

  for (let i = 0; i < 500; i++) {
    await settleMicrotasks(24);
    if ((read("round.cursor") as number) >= winEvalIndex) break;
    recordStep("spin", i * 16);
    clock.advance(16);
  }

  const restStart = clock.system.now();
  let idleAtMs: number | undefined;
  for (let elapsed = 0; elapsed <= 30_000; elapsed += 16) {
    await settleMicrotasks(24);
    const atMs = clock.system.now() - restStart;
    const step = recordStep("win", atMs);
    if (step.lifecycle === "idle" && idleAtMs === undefined) idleAtMs = atMs;
    if (
      idleAtMs !== undefined &&
      atMs - idleAtMs >= 2000 &&
      (minWinSteps === undefined || winSteps.length >= minWinSteps)
    ) {
      break;
    }
    clock.advance(16);
  }

  return {
    restSnapshot,
    spinSteps,
    winSteps,
    failures,
    idleAtMs,
    lifecycle: read("lifecycle"),
    settledWin: read("settled.win"),
    shownWin: read("shown.win"),
    settledBalance: read("settled.balance"),
    shownBalance: read("shown.balance"),
    prePayBalance,
    postPayBalance,
    formattedWin: winMinor === "0" ? "" : formatMoney(winMinor, fmt),
    highlightGrids,
    preludeLiftedBeforeSkip,
  };
}

function checkReadoutAttachments(
  label: string,
  key: string,
  kind: "win" | "balance",
  qAtt: readonly Attached[],
  restAtt: readonly Attached[],
  lAtt: readonly Attached[],
  checkText: (text: string) => string | undefined,
  issues: Set<string>,
) {
  if (qAtt.length !== restAtt.length) {
    issues.add(
      `[${label}] Unexpected attachment count on ${key} (${qAtt.length} vs rest ${restAtt.length})`,
    );
    return;
  }
  for (let i = 0; i < qAtt.length; i++) {
    const qItem = qAtt[i]!;
    const rItem = restAtt[i]!;
    if (!("text" in qItem) || !("text" in rItem)) {
      if (!sameValue(qItem, lAtt[i]))
        issues.add(`[${label}] Non-text attachment changed on ${key}`);
      continue;
    }
    const qScale = qItem.scale ?? 1;
    const rScale = rItem.scale ?? 1;
    if (qScale !== rScale || qScale !== 1)
      issues.add(
        `[${label}] ${kind} readout scale on ${key} was ${qScale} (rest ${rScale})`,
      );
    if (!sameValue(qItem.look, rItem.look))
      issues.add(`[${label}] ${kind} readout look changed on ${key}`);
    const fault = checkText(qItem.text);
    if (fault) issues.add(`[${label}] ${fault} on ${key}`);
  }
}

interface CompareState {
  readonly label: string;
  readonly isLoss: boolean;
  readonly multiLine: boolean;
  readonly winningCellCount: number;
  readonly parts: ResolvedParts;
  readonly quiet: RunResult;
  readonly lossButtons: ReadonlyMap<string, ReadonlySet<number>>;
  readonly expectedBoxes: ReadonlyMap<string, readonly ExpectedCellBox[]>;
  readonly boxColors: Map<string, string>;
  readonly boxTracks: Map<string, BoxTrack>;
  readonly cellsDrawn: Set<string>;
  readonly issues: Set<string>;
  sawWinAmount: boolean;
}

function checkHighlightElement(
  state: CompareState,
  key: string,
  q: RecordedStep,
  qAtt: readonly Attached[],
  lAtt: readonly Attached[],
) {
  const { label, issues } = state;
  const nonDraw = (list: readonly Attached[]) =>
    list.filter((a) => !("shapes" in a));
  if (!sameValue(nonDraw(qAtt), nonDraw(lAtt)))
    issues.add(`[${label}] Attachment changed on ${key}`);

  const qShapes = qAtt.flatMap((a) => ("shapes" in a ? a.shapes : []));
  const lShapes = lAtt.flatMap((a) => ("shapes" in a ? a.shapes : []));
  for (const ls of lShapes) {
    if (!qShapes.some((qs) => sameValue(qs, ls)))
      issues.add(`[${label}] Loss shape missing on ${key}`);
  }
  const extra = qShapes.filter(
    (qs) => !lShapes.some((ls) => sameValue(qs, ls)),
  );
  if (extra.length === 0) return;
  if (state.isLoss || q.phase === "spin") {
    issues.add(`[${label}] Unexpected box shape on ${key}`);
    return;
  }

  const expected = state.expectedBoxes.get(key) ?? [];
  const seen = new Set<string>();
  const parsed: { cellKey: string; color: string; opacity: number }[] = [];
  for (const shape of extra) {
    const res = plainBoxFault(shape, expected);
    if ("fault" in res) {
      issues.add(`[${label}] Non-plain box on ${key}: ${res.fault}`);
      continue;
    }
    if (seen.has(res.cellKey)) {
      issues.add(`[${label}] Duplicate box on cell ${res.cellKey} of ${key}`);
      continue;
    }
    seen.add(res.cellKey);
    state.cellsDrawn.add(res.cellKey);
    parsed.push(res);
  }
  for (const box of parsed) {
    const knownColor = state.boxColors.get(key);
    if (knownColor === undefined) state.boxColors.set(key, box.color);
    else if (box.color !== knownColor)
      issues.add(
        `[${label}] Box color changed on ${key}: ${knownColor} -> ${box.color}`,
      );
    const trackKey = `${key}:${box.cellKey}`;
    const track = state.boxTracks.get(trackKey);
    if (!track) {
      if (box.opacity < -1e-6 || box.opacity > 1 + 1e-6)
        issues.add(
          `[${label}] Box opacity ${box.opacity} outside [0, 1] on ${key}`,
        );
      state.boxTracks.set(trackKey, {
        firstAtMs: q.atMs,
        cellsSeenAtStart: state.cellsDrawn.size,
        lastOpacity: box.opacity,
        phase:
          q.lifecycle === "idle"
            ? "leaving"
            : box.opacity >= 1 - 1e-6
              ? "standing"
              : "rising",
      });
    } else {
      const fault = checkBoxOpacityStep(
        track,
        box.opacity,
        q.atMs,
        q.lifecycle === "idle",
        state.multiLine,
        state.cellsDrawn.size,
        state.winningCellCount,
      );
      if (fault) issues.add(`[${label}] ${fault} on ${key}`);
    }
  }
}

function compareElement(
  state: CompareState,
  key: string,
  q: RecordedStep,
  l: RecordedStep,
  qEl: ElementSnapshot,
  lEl: ElementSnapshot,
  rEl: ElementSnapshot | undefined,
) {
  const { label, parts, quiet, issues } = state;
  const { pose: qPose, attached: qAtt, reels: qReels, ...qRest } = qEl;
  const { pose: lPose, attached: lAtt, reels: lReels, ...lRest } = lEl;
  if (!sameValue(qRest, lRest))
    issues.add(`[${label}] Element state changed: ${key}`);
  if (!sameValue(qReels, lReels))
    issues.add(`[${label}] Reel state changed on ${key}`);

  if (parts.buttonElements.has(key)) {
    const { opacity: qOp, ...qPoseRest } = qPose;
    const { opacity: lOp, ...lPoseRest } = lPose;
    const allowed = state.lossButtons.get(key)?.has(qOp) ?? false;
    const idleMismatch =
      q.lifecycle === "idle" && l.lifecycle === "idle" && qOp !== lOp;
    if (!sameValue(qPoseRest, lPoseRest) || !allowed || idleMismatch)
      issues.add(`[${label}] Piece changed: ${key}`);
  } else if (!sameValue(qPose, lPose)) {
    issues.add(`[${label}] Piece changed: ${key}`);
  }

  if (parts.highlightElements.has(key)) {
    checkHighlightElement(state, key, q, qAtt, lAtt);
  } else if (parts.winReadoutElements.has(key) && rEl) {
    checkReadoutAttachments(
      label,
      key,
      "win",
      qAtt,
      rEl.attached,
      lAtt,
      (text) => {
        if (state.isLoss || q.phase === "spin")
          return text === "" ? undefined : `Unexpected win text "${text}"`;
        if (q.lifecycle !== "idle" && q.atMs < 600 - 16)
          return text === ""
            ? undefined
            : `Win amount "${text}" shown before boxes finished (at ${q.atMs} ms)`;
        if (text === "")
          return q.lifecycle === "idle"
            ? `Win amount ${quiet.formattedWin} missing at idle`
            : undefined;
        if (text !== quiet.formattedWin)
          return `Unexpected win amount "${text}" (expected "${quiet.formattedWin}")`;
        state.sawWinAmount = true;
        return undefined;
      },
      issues,
    );
  } else if (parts.balanceReadoutElements.has(key) && rEl) {
    checkReadoutAttachments(
      label,
      key,
      "balance",
      qAtt,
      rEl.attached,
      lAtt,
      (text) => {
        if (q.lifecycle === "idle" && q.phase === "win")
          return text === quiet.postPayBalance
            ? undefined
            : `Balance "${text}" at idle (expected "${quiet.postPayBalance}")`;
        return text === quiet.prePayBalance || text === quiet.postPayBalance
          ? undefined
          : `Unexpected balance text "${text}" (expected "${quiet.prePayBalance}" or "${quiet.postPayBalance}")`;
      },
      issues,
    );
  } else if (!sameValue(qAtt, lAtt)) {
    issues.add(`[${label}] Attachment changed on ${key}`);
  }
}

function compareCase(
  label: string,
  round: RecordedRound,
  quiet: RunResult,
  loss: RunResult,
  parts: ResolvedParts,
  isLoss: boolean,
  bet: string,
  hasNonLand: boolean,
  usedPrelude: boolean,
): string[] {
  const problems: string[] = [];
  for (const [tag, run] of [
    ["Quiet", quiet],
    ["Losing", loss],
  ] as const) {
    if (run.failures.length > 0)
      problems.push(
        `[${label}] ${tag} round failed: ${run.failures.map(String).join("; ")}`,
      );
    if (run.lifecycle !== "idle" || run.idleAtMs === undefined)
      problems.push(
        `[${label}] ${tag} round never finished (${JSON.stringify(run.lifecycle)}).`,
      );
  }
  if (usedPrelude && hasNonLand && !quiet.preludeLiftedBeforeSkip)
    problems.push(
      `[${label}] Big win prelude never lifted a symbol before skip.`,
    );
  if (quiet.idleAtMs === undefined || loss.idleAtMs === undefined)
    return problems;

  const expectedWin = toMinorUnits(round.total, bet, round.wager) ?? "0";
  if (quiet.settledWin !== expectedWin || quiet.shownWin !== expectedWin)
    problems.push(
      `[${label}] Expected win ${expectedWin}, got settled=${JSON.stringify(quiet.settledWin)} shown=${JSON.stringify(quiet.shownWin)}.`,
    );
  if (quiet.shownBalance !== quiet.settledBalance)
    problems.push(
      `[${label}] Balance mismatch: shown=${JSON.stringify(quiet.shownBalance)} settled=${JSON.stringify(quiet.settledBalance)}.`,
    );

  const winEval = round.events.find(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const accepted =
    winEval && winEval.payload.kind === "win-rules-evaluated"
      ? winEval.payload.candidates.filter((c) => c.disposition === "accepted")
      : [];
  const multiLine = accepted.length > 1;
  const winningCells = new Map<string, readonly [number, number]>();
  for (const c of accepted) {
    for (const [reel, row] of c.positions)
      winningCells.set(`${reel},${row}`, [reel, row]);
  }
  // Plan-fixed timing: 1 line -> 600 ms (±1 frame); several -> (600..1,200 ms + 1 frame).
  if (!isLoss && parts.highlightElements.size > 0) {
    if (!multiLine) {
      if (quiet.idleAtMs < 600 - 16 || quiet.idleAtMs > 600 + 32)
        problems.push(
          `[${label}] Single-line quiet duration ${quiet.idleAtMs} ms outside 600 ms (±1 frame).`,
        );
    } else if (quiet.idleAtMs <= 600 || quiet.idleAtMs > 1200 + 32) {
      problems.push(
        `[${label}] Multi-line quiet duration ${quiet.idleAtMs} ms outside (600..1,200 ms + 1 frame).`,
      );
    }
  }

  const expectedBoxes = new Map<string, ExpectedCellBox[]>();
  for (const key of parts.highlightElements) {
    const grid = quiet.highlightGrids.get(key);
    const list: ExpectedCellBox[] = [];
    if (grid) {
      for (const [cellKey, [reel, row]] of winningCells) {
        const cell = grid[reel]?.[row];
        if (cell) list.push(expectedPlainBox(cellKey, cell));
      }
    }
    expectedBoxes.set(key, list);
  }
  const lossButtons = new Map<string, Set<number>>();
  for (const step of [...loss.spinSteps, ...loss.winSteps]) {
    for (const key of parts.buttonElements) {
      const dot = key.indexOf(".");
      const el =
        dot >= 0
          ? step.snapshot.scenes[key.slice(0, dot)]?.elements[
              key.slice(dot + 1)
            ]
          : undefined;
      if (!el) continue;
      let set = lossButtons.get(key);
      if (!set) lossButtons.set(key, (set = new Set()));
      set.add(el.pose.opacity);
    }
  }

  const state: CompareState = {
    label,
    isLoss,
    multiLine,
    winningCellCount: winningCells.size,
    parts,
    quiet,
    lossButtons,
    expectedBoxes,
    boxColors: new Map(),
    boxTracks: new Map(),
    cellsDrawn: new Set(),
    issues: new Set(),
    sawWinAmount: false,
  };
  const stripPlay = (value: Json): Json => {
    if (!Array.isArray(value)) return value;
    return (value as readonly Json[]).map((item): Json =>
      typeof item === "object" && item !== null && !Array.isArray(item)
        ? Object.fromEntries(Object.entries(item).filter(([k]) => k !== "play"))
        : item,
    );
  };

  for (const [qSteps, lSteps] of [
    [quiet.spinSteps, loss.spinSteps],
    [quiet.winSteps, loss.winSteps],
  ] as const) {
    for (let i = 0; i < Math.max(qSteps.length, lSteps.length); i++) {
      const q = qSteps[Math.min(i, qSteps.length - 1)];
      const l = lSteps[Math.min(i, lSteps.length - 1)];
      if (!q || !l) continue;
      for (const [name, a, b] of [
        ["Clip", q.clips, l.clips],
        ["Sound", q.sounds, l.sounds],
        ["Playing sound", q.playingSounds, l.playingSounds],
      ] as const) {
        const diff = diffMultiset(a, b);
        for (const x of diff.onlyA)
          state.issues.add(`[${label}] ${name} in quiet only: ${x}`);
        for (const x of diff.onlyB)
          state.issues.add(`[${label}] ${name} in loss only: ${x}`);
      }
      const { playing: qPlay, scenes: qScenes, ...qStageRest } = q.snapshot;
      const { playing: lPlay, scenes: lScenes, ...lStageRest } = l.snapshot;
      if (!sameValue(qStageRest, lStageRest))
        state.issues.add(
          `[${label}] Stage state differed: quiet=${JSON.stringify(qStageRest)} loss=${JSON.stringify(lStageRest)}`,
        );
      if (!sameValue(stripPlay(qPlay), stripPlay(lPlay)))
        state.issues.add(`[${label}] Active clips differed`);

      for (const sceneId of new Set([
        ...Object.keys(qScenes),
        ...Object.keys(lScenes),
      ])) {
        const qScene = qScenes[sceneId];
        const lScene = lScenes[sceneId];
        if (!qScene || !lScene) {
          state.issues.add(`[${label}] Scene presence differed: ${sceneId}`);
          continue;
        }
        const { elements: qEls, lifted: qLift, ...qSceneRest } = qScene;
        const { elements: lEls, lifted: lLift, ...lSceneRest } = lScene;
        if (!sameValue(qSceneRest, lSceneRest))
          state.issues.add(
            `[${label}] Scene state differed on ${sceneId}: quiet=${JSON.stringify(qSceneRest)} loss=${JSON.stringify(lSceneRest)}`,
          );
        if (!sameValue(qLift, lLift)) {
          const ld = diffMultiset(
            qLift.map(({ column, row }) => `${sceneId}@${column},${row}`),
            lLift.map(({ column, row }) => `${sceneId}@${column},${row}`),
          );
          for (const c of ld.onlyA)
            state.issues.add(
              `[${label}] Lifted symbol in quiet only${q.phase === "spin" ? " (lingered during spin)" : ""}: ${c}`,
            );
          for (const c of ld.onlyB)
            state.issues.add(`[${label}] Lifted symbol in loss only: ${c}`);
        }
        for (const elId of new Set([
          ...Object.keys(qEls),
          ...Object.keys(lEls),
        ])) {
          const qEl = qEls[elId];
          const lEl = lEls[elId];
          if (!qEl || !lEl) {
            state.issues.add(
              `[${label}] Element presence differed: ${sceneId}.${elId}`,
            );
            continue;
          }
          compareElement(
            state,
            `${sceneId}.${elId}`,
            q,
            l,
            qEl,
            lEl,
            quiet.restSnapshot.scenes[sceneId]?.elements[elId],
          );
        }
      }
    }
  }

  if (!isLoss) {
    if (state.cellsDrawn.size === 0)
      state.issues.add(`[${label}] No plain win box was shown.`);
    else {
      for (const cellKey of winningCells.keys()) {
        if (!state.cellsDrawn.has(cellKey))
          state.issues.add(
            `[${label}] Missing plain box for winning cell ${cellKey}.`,
          );
      }
    }
    if (!state.sawWinAmount)
      state.issues.add(
        `[${label}] Win amount ${quiet.formattedWin} was never shown.`,
      );
    const last = quiet.winSteps.at(-1);
    if (last) {
      for (const key of parts.highlightElements) {
        const dot = key.indexOf(".");
        const el =
          dot >= 0
            ? last.snapshot.scenes[key.slice(0, dot)]?.elements[
                key.slice(dot + 1)
              ]
            : undefined;
        if (el?.attached.some((a) => "shapes" in a && a.shapes.length > 0))
          state.issues.add(`[${label}] Box remained 2 s after idle on ${key}.`);
      }
    }
  }
  problems.push(...state.issues);
  return problems;
}

export async function checkCelebration({
  game,
  scene,
  rounds,
  math,
  extraLibraries = [],
}: CelebrationCheckInput): Promise<string[]> {
  const problems: string[] = [];
  const scenes = scenesOf({ scene });
  const libraries = [...registry, ...extraLibraries];
  const parts = inspectResolved(game, scenes, libraries);
  const reps = selectRepresentativeRounds(
    [...rounds.values(), ...(math?.rounds ?? [])],
    parts.extraRules,
  );
  if (reps.length === 0)
    return ["The game has no recorded winning round to test."];

  const bet = betLevelsOf(game)[0] ?? "100";
  const betNum = BigInt(bet);
  const hasNonLand = Object.values(scenes).some((s) =>
    s.clips?.some((c) => c.subject.kind === "symbol" && c.name !== "land"),
  );
  const seenHalfCombos = new Set<string>();
  const firstRep = reps[0]!;
  const bigWin = scaleRound(
    firstRep.round,
    BigInt(firstRep.round.wager) * 8n,
    betNum,
    firstRep.overrideRuleId,
  );

  for (let repIndex = 0; repIndex < reps.length; repIndex++) {
    const rep = reps[repIndex]!;
    const wager = BigInt(rep.round.wager);
    const repCases: {
      label: string;
      round: RecordedRound;
      isLoss: boolean;
      prelude?: { readonly round: RecordedRound };
    }[] = [
      {
        label: `${rep.label} exact-bet`,
        round: scaleRound(rep.round, wager, betNum, rep.overrideRuleId),
        isLoss: false,
      },
    ];
    if (!seenHalfCombos.has(rep.combo)) {
      seenHalfCombos.add(rep.combo);
      repCases.push({
        label: `${rep.label} half-bet`,
        round: scaleRound(rep.round, wager / 2n, betNum, rep.overrideRuleId),
        isLoss: false,
      });
    }
    if (repIndex === 0) {
      repCases.push(
        {
          label: `${rep.label} after-skipped-big-win quiet`,
          round: scaleRound(rep.round, wager, betNum, rep.overrideRuleId),
          isLoss: false,
          prelude: { round: bigWin },
        },
        {
          label: `${rep.label} after-skipped-big-win loss`,
          round: makeLossFrom(rep.round),
          isLoss: true,
          prelude: { round: bigWin },
        },
      );
    }

    const runs: { entry: (typeof repCases)[number]; result: RunResult }[] = [];
    let maxWinSteps = 0;
    let maxPreludeWinSteps = 0;
    for (const entry of repCases) {
      const result = await runSingleRound(
        game,
        scenes,
        parts,
        libraries,
        entry.round,
        undefined,
        entry.prelude,
      );
      if (entry.prelude)
        maxPreludeWinSteps = Math.max(
          maxPreludeWinSteps,
          result.winSteps.length,
        );
      else maxWinSteps = Math.max(maxWinSteps, result.winSteps.length);
      runs.push({ entry, result });
    }

    const lossRound = makeLossFrom(rep.round);
    const lossRun = await runSingleRound(
      game,
      scenes,
      parts,
      libraries,
      lossRound,
      maxWinSteps,
    );
    const preludeLossRun =
      maxPreludeWinSteps > 0
        ? await runSingleRound(
            game,
            scenes,
            parts,
            libraries,
            lossRound,
            maxPreludeWinSteps,
            { round: makeLossFrom(bigWin), skipEarly: true },
          )
        : undefined;

    for (const { entry, result } of runs) {
      problems.push(
        ...compareCase(
          entry.label,
          entry.round,
          result,
          entry.prelude && preludeLossRun ? preludeLossRun : lossRun,
          parts,
          entry.isLoss,
          bet,
          hasNonLand,
          entry.prelude !== undefined,
        ),
      );
    }
  }
  return problems;
}
