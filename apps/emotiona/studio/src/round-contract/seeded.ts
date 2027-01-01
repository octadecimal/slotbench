import { amount, array, ensure, id, index, object, version } from "./wire";
import {
  baseWager,
  composedEvaluatorVersion,
  defaultDimensions,
  holdScopes,
  maxComposedSteps,
  readDimensions,
  readWagerMode,
} from "./composed";
import type { GridDimensions, HoldScope } from "./composed";
import { independentEvaluatorVersion, maxCellWeight } from "./independent";
import { freeSpinsVersion, verifyFreeSpins } from "./free-spins";
import {
  gridEffectsVersion,
  readGridTransformation,
  roundCounterThreshold,
  verifyGridEffects,
} from "./grid-effects";
import { verifySymbolConversion } from "./symbol-conversion";
import { verifySymbolDrops } from "./symbol-drops";

export interface RoundCounterState {
  readonly entry: number;
  readonly visible: number;
  readonly exit: number;
  readonly converted: boolean;
}

function readRoundCounterState(input: unknown): RoundCounterState {
  const wire = object(input, "entry visible exit converted");
  const entry = u32(wire.entry);
  const visible = u32(wire.visible);
  const exit = u32(wire.exit);
  ensure(
    typeof wire.converted === "boolean",
    "invalid roundCounter converted flag",
  );
  ensure(
    entry < roundCounterThreshold && exit < roundCounterThreshold,
    "invalid roundCounter state",
  );
  const expectedConverted = entry + visible >= roundCounterThreshold;
  const expectedExit = expectedConverted ? 0 : entry + visible;
  ensure(
    wire.converted === expectedConverted && exit === expectedExit,
    "roundCounter transition arithmetic mismatch",
  );
  return { entry, visible, exit, converted: wire.converted };
}

import { readWinCandidates, winRulesVersion } from "./win-rules";
import { topologyEvaluatorVersion } from "./topology";
import { readRoundMaximumReturn, roundAward } from "./maximum-return";
import type { MaximumReturnPolicy } from "./maximum-return";

const maxSteps = 4096;
const maxModeDepth = 17;

function seededId(input: unknown): string {
  const value = id(input);
  ensure(value.length <= 64 && !/[^A-Za-z0-9_.-]/.test(value), "invalid ID");
  return value;
}

function u32(input: unknown): number {
  const value = index(input);
  ensure(value <= 0xffff_ffff, "invalid unsigned integer");
  return value;
}

function readVariable(input: unknown) {
  const { type, value } = object(input, "type value");
  switch (type) {
    case "counter":
      return { type, value: u32(value) };
    case "amount":
      return { type, value: amount(value) };
    case "flag":
      ensure(typeof value === "boolean", "invalid flag");
      return { type, value };
    case "text":
      return { type, value: seededId(value) };
    default:
      throw new Error("unknown variable type");
  }
}

function readHeldCells(
  input: unknown,
  dimensions: GridDimensions,
): { position: [number, number]; scope: HoldScope }[] {
  return array(input, (entry) => {
    const wire = object(entry, "position scope");
    const [column, row] = array(wire.position, index, 2);
    ensure(
      column !== undefined &&
        column < dimensions.reels &&
        row !== undefined &&
        row < dimensions.rows,
      "invalid held cell position",
    );
    const scope = holdScopes.find((item) => item === wire.scope);
    ensure(scope !== undefined, "invalid held cell scope");
    return { position: [column, row], scope };
  });
}

function readLockedValues(
  input: unknown,
  dimensions: GridDimensions,
): [[number, number], bigint][] {
  return array(input, (entry) => {
    ensure(
      Array.isArray(entry) && entry.length === 2,
      "invalid locked coin value",
    );
    const [column, row] = array(entry[0], index, 2);
    ensure(
      column !== undefined &&
        column < dimensions.reels &&
        row !== undefined &&
        row < dimensions.rows,
      "invalid locked coin position",
    );
    return [[column, row], amount(entry[1])];
  });
}

function readPayload(
  input: unknown,
  dimensions: GridDimensions = defaultDimensions,
  allowNullCells = false,
) {
  ensure(
    typeof input === "object" && input !== null && "kind" in input,
    "missing event kind",
  );
  const { kind } = input;
  switch (kind) {
    case "round-started": {
      const hasDimensions =
        "dimensions" in input && input.dimensions !== undefined;
      const hasWagerMode =
        "wagerMode" in input && input.wagerMode !== undefined;
      const hasEntryCounter =
        "entryCounter" in input && input.entryCounter !== undefined;
      const wire = object(
        input,
        `kind${hasDimensions ? " dimensions" : ""}${hasWagerMode ? " wagerMode" : ""}${hasEntryCounter ? " entryCounter" : ""}`,
      );
      const entryCounter = hasEntryCounter ? u32(wire.entryCounter) : undefined;
      if (entryCounter !== undefined) {
        ensure(
          entryCounter < roundCounterThreshold,
          "invalid entryCounter in round-started",
        );
      }
      return {
        kind,
        ...(hasDimensions && { dimensions: readDimensions(wire.dimensions) }),
        ...(hasWagerMode && { wagerMode: readWagerMode(wire.wagerMode) }),
        ...(entryCounter !== undefined && { entryCounter }),
      };
    }
    case "spin-started":
    case "feature-entered":
    case "feature-exited":
      object(input, "kind");
      return { kind };
    case "drawn": {
      const wire = object(input, "kind id bound value rejected");
      const bound = u32(wire.bound);
      const value = u32(wire.value);
      const rejected = u32(wire.rejected);
      ensure(value < bound && rejected < 64, "invalid accepted draw");
      return { kind, id: seededId(wire.id), bound, value, rejected };
    }
    case "grid-revealed": {
      const hasHeld = "heldCells" in input && input.heldCells !== undefined;
      const hasLocked =
        "lockedValues" in input && input.lockedValues !== undefined;
      const wire = object(
        input,
        `kind stops columns${hasHeld ? " heldCells" : ""}${hasLocked ? " lockedValues" : ""}`,
      );
      const cellReader = allowNullCells
        ? (cell: unknown) => (cell === null ? null : seededId(cell))
        : seededId;
      return {
        kind,
        stops: array(wire.stops, u32, dimensions.reels),
        columns: array(
          wire.columns,
          (column) => array(column, cellReader, dimensions.rows),
          dimensions.reels,
        ),
        ...(hasHeld && {
          heldCells: readHeldCells(wire.heldCells, dimensions),
        }),
        ...(hasLocked && {
          lockedValues: readLockedValues(wire.lockedValues, dimensions),
        }),
      };
    }
    case "cells-revealed": {
      const hasHeld = "heldCells" in input && input.heldCells !== undefined;
      const hasLocked =
        "lockedValues" in input && input.lockedValues !== undefined;
      const wire = object(
        input,
        `kind columns${hasHeld ? " heldCells" : ""}${hasLocked ? " lockedValues" : ""}`,
      );
      const cellReader = allowNullCells
        ? (cell: unknown) => (cell === null ? null : seededId(cell))
        : seededId;
      return {
        kind,
        columns: array(
          wire.columns,
          (column) => array(column, cellReader, dimensions.rows),
          dimensions.reels,
        ),
        ...(hasHeld && {
          heldCells: readHeldCells(wire.heldCells, dimensions),
        }),
        ...(hasLocked && {
          lockedValues: readLockedValues(wire.lockedValues, dimensions),
        }),
      };
    }
    case "grid-transformed":
      return readGridTransformation(input, dimensions);
    case "variable-set": {
      const {
        scope,
        id: variableId,
        previous,
        value,
      } = object(input, "kind scope id previous value");
      ensure(
        scope === "round" || scope === "feature" || scope === "spin",
        "unknown variable scope",
      );
      const after = readVariable(value);
      const before = previous === null ? null : readVariable(previous);
      ensure(
        before === null || before.type === after.type,
        "variable type changed",
      );
      return {
        kind,
        scope,
        id: seededId(variableId),
        previous: before,
        value: after,
      } as const;
    }
    case "win-rules-evaluated": {
      const wire = object(input, "kind candidates");
      return {
        kind,
        candidates: readWinCandidates(wire.candidates, dimensions),
      };
    }
    case "award-applied": {
      const wire = object(input, "kind id requested");
      return { kind, id: seededId(wire.id), requested: amount(wire.requested) };
    }
    case "round-completed": {
      const { reason } = object(input, "kind reason");
      ensure(
        reason === "finished" || reason === "hard-cap",
        "unknown completion reason",
      );
      return { kind, reason };
    }
    default:
      throw new Error("unknown event kind");
  }
}

function readEvent(
  input: unknown,
  readTotal: typeof amount,
  dimensions: GridDimensions,
  allowNullCells: boolean,
) {
  const wire = object(input, "sequence modePath delta runningTotal payload");
  return {
    sequence: index(wire.sequence),
    modePath: array(wire.modePath, seededId),
    delta: amount(wire.delta),
    runningTotal: readTotal(wire.runningTotal),
    payload: readPayload(wire.payload, dimensions, allowNullCells),
  };
}

type Variables = Map<string, ReturnType<typeof readVariable>>;
type VariableSet = Extract<
  ReturnType<typeof readPayload>,
  { kind: "variable-set" }
>;

export class SeededVariableState {
  private readonly round: Variables = new Map();
  private readonly features: Variables[] = [];
  private spin: Variables | undefined;

  get scopes() {
    return {
      round: this.round,
      feature: this.features.at(-1),
      spin: this.spin,
    };
  }

  startSpin() {
    this.spin = new Map();
  }

  enterFeature() {
    this.features.push(new Map());
    this.spin = undefined;
  }

  exitFeature() {
    this.features.pop();
    this.spin = undefined;
  }

  set({ scope, id, previous, value }: VariableSet) {
    const variables = this.scopes[scope];
    ensure(variables, "inactive variable scope");
    const actual = variables.get(id);
    ensure(
      actual?.type === previous?.type && actual?.value === previous?.value,
      "variable previous value disagrees with scoped state",
    );
    variables.set(id, value);
  }
}

export function readSeededEvents(
  input: unknown,
  continuationCap?: bigint,
  readTotal = amount,
  maxEventSteps = maxSteps,
  explicitDimensions?: GridDimensions,
) {
  ensure(
    Array.isArray(input) && input.length >= 2,
    "expected a complete sequence of round events",
  );
  // Peek round-started dimensions so self-contained v8 ledgers validate without a snapshot.
  let dimensions = explicitDimensions ?? defaultDimensions;
  let hasV8Dimensions = explicitDimensions !== undefined;
  const rawFirst: unknown = input[0];
  if (
    typeof rawFirst === "object" &&
    rawFirst !== null &&
    "payload" in rawFirst
  ) {
    const rawPayload: unknown = rawFirst.payload;
    if (
      typeof rawPayload === "object" &&
      rawPayload !== null &&
      "dimensions" in rawPayload
    ) {
      const rawDims: unknown = rawPayload.dimensions;
      if (rawDims !== undefined) {
        const parsedDims = readDimensions(rawDims);
        if (explicitDimensions) {
          ensure(
            parsedDims.reels === explicitDimensions.reels &&
              parsedDims.rows === explicitDimensions.rows,
            "round dimensions mismatch",
          );
        }
        dimensions = parsedDims;
        hasV8Dimensions = true;
      }
    }
  }
  const effectiveStepCap = hasV8Dimensions
    ? Math.max(maxEventSteps, maxComposedSteps)
    : maxEventSteps;
  ensure(
    input.length <= effectiveStepCap + 2,
    "expected a complete sequence of round events",
  );
  const events = array(input, (event) =>
    readEvent(event, readTotal, dimensions, hasV8Dimensions),
  );
  const first = events[0];
  const last = events.at(-1);
  ensure(
    first?.payload.kind === "round-started" &&
      first.modePath.length === 1 &&
      last?.payload.kind === "round-completed",
    "missing round start or completion events",
  );
  let path = first.modePath;
  const variables = new SeededVariableState();
  let total = 0n;
  const awards = new Set<string>();
  for (const [sequence, event] of events.entries()) {
    const { payload, delta, modePath, runningTotal } = event;
    ensure(
      event.sequence === sequence,
      "missing or out-of-order event sequence",
    );
    ensure(
      (payload.kind !== "round-started" || event === first) &&
        (payload.kind !== "round-completed" || event === last),
      "unexpected round boundary event",
    );
    if (payload.kind === "feature-entered") {
      const mode = modePath.at(-1);
      ensure(
        mode !== undefined && path.length < maxModeDepth,
        "invalid feature entry",
      );
      path = [...path, mode];
      variables.enterFeature();
    }
    ensure(
      modePath.length === path.length &&
        modePath.every((mode, depth) => mode === path[depth]),
      "invalid event mode path",
    );
    switch (payload.kind) {
      case "feature-exited":
        ensure(path.length > 1, "invalid feature exit");
        path = path.slice(0, -1);
        variables.exitFeature();
        break;
      case "spin-started":
        variables.startSpin();
        break;
      case "variable-set":
        variables.set(payload);
        break;
      case "award-applied": {
        const remaining =
          continuationCap === undefined ? null : continuationCap - total;
        ensure(
          !awards.has(payload.id) &&
            payload.requested > 0n &&
            (remaining === null
              ? delta > 0n && delta <= payload.requested
              : delta ===
                (remaining < payload.requested
                  ? remaining
                  : payload.requested)),
          "invalid award credit",
        );
        awards.add(payload.id);
        break;
      }
      case "round-completed":
        ensure(
          continuationCap === undefined || payload.reason === "finished",
          "capped continuation must finish the round",
        );
        ensure(
          payload.reason !== "finished" || path.length === 1,
          "unfinished feature path",
        );
        break;
    }
    ensure(
      (payload.kind === "award-applied" || delta === 0n) &&
        runningTotal === total + delta,
      "inconsistent event totals",
    );
    total = runningTotal;
  }
  verifyReelShift(events, hasV8Dimensions, dimensions);
  verifySymbolDrops(events, hasV8Dimensions, dimensions);
  verifySymbolConversion(events);
  return { events, total, completion: last.payload.reason };
}

function verifyReelShift(
  events: readonly ReturnType<typeof readEvent>[],
  composed: boolean,
  dimensions: GridDimensions,
) {
  const shiftAt = events.findIndex(
    ({ payload }) =>
      payload.kind === "grid-transformed" && payload.operation === "reel-shift",
  );
  if (shiftAt < 0) return;

  const start = events[0]?.payload;
  const revealAt = dimensions.reels + 2;
  const reveal = events[revealAt]?.payload;
  const shift = events[shiftAt]?.payload;
  ensure(
    composed &&
      start?.kind === "round-started" &&
      !start.wagerMode &&
      start.entryCounter === undefined &&
      events[1]?.payload.kind === "spin-started" &&
      reveal?.kind === "grid-revealed" &&
      !reveal.heldCells &&
      !reveal.lockedValues &&
      shift?.kind === "grid-transformed" &&
      shift.reelMoves &&
      shift.reelMoves.length > 0 &&
      shift.action === "reel-shift" &&
      shift.drawSequences.length === 0 &&
      shift.held.length === 0 &&
      !shift.heldCells &&
      !shift.lockedValues &&
      shift.collected === 0n &&
      shift.subtotal === undefined &&
      JSON.stringify(reveal.columns) === JSON.stringify(shift.before),
    "Invalid reel shift evidence.",
  );
  const moved = new Set<number>();
  let precedingReel = -1;
  for (const [reel, original, final] of shift.reelMoves) {
    const draw = events[reel + 2]?.payload;
    ensure(
      reel < dimensions.reels &&
        reel > precedingReel &&
        draw?.kind === "drawn" &&
        original === reveal.stops[reel] &&
        final === (original + draw.bound - 1) % draw.bound,
      "Reel shift stops disagree with the original draw.",
    );
    moved.add(reel);
    precedingReel = reel;
  }
  const positions: number[][] = [];
  for (const [reel, before] of shift.before.entries()) {
    const draw = events[reel + 2]?.payload;
    ensure(
      draw?.kind === "drawn" &&
        draw.id === `reel-${reel}` &&
        draw.value === reveal.stops[reel],
      "Reel reveal stops disagree with their draws.",
    );
    const after = shift.after[reel]!;
    let inactive = false;
    for (const [row, symbol] of before.entries()) {
      inactive ||= symbol === null;
      ensure(!inactive || symbol === null, "Reel shift has an inactive gap.");
      const changed = moved.has(reel) && !inactive;
      if (changed) positions.push([reel, row]);
      ensure(
        changed
          ? after[row] !== null &&
              (row === 0
                ? draw.bound !== 1 || after[row] === symbol
                : after[row] === before[row - 1])
          : after[row] === symbol,
        "Reel shift window disagrees with the original grid.",
      );
    }
  }
  ensure(
    JSON.stringify(positions) === JSON.stringify(shift.positions),
    "Reel shift positions disagree with moved reels.",
  );

  const checkEvaluation = (from: number, to: number, capped: boolean) => {
    const evaluation = events[from]?.payload;
    ensure(
      evaluation?.kind === "win-rules-evaluated",
      "Missing reel shift evaluation.",
    );
    const wins = evaluation.candidates.filter(
      ({ disposition }) => disposition === "accepted",
    );
    const credits = events.slice(from + 1, to);
    ensure(
      (capped
        ? credits.length > 0 && credits.length <= wins.length
        : credits.length === wins.length) &&
        wins.every(({ id }) => id.startsWith(`grid-${from}.`)) &&
        credits.every(
          ({ payload }, i) =>
            payload.kind === "award-applied" &&
            payload.id === wins[i]?.id &&
            payload.requested === wins[i].amount,
        ),
      "Reel shift evaluation disagrees with its credits.",
    );
  };
  checkEvaluation(revealAt + 1, shiftAt, false);
  const completion = events.at(-1)?.payload;
  checkEvaluation(
    shiftAt + 1,
    events.length - 1,
    completion?.kind === "round-completed" && completion.reason === "hard-cap",
  );
}

export type ExpectedRoundExecution = {
  readonly cap: bigint | null;
  readonly stepLimit: number;
  readonly policy: MaximumReturnPolicy | undefined;
};

function readExecution(
  input: unknown,
  maximumReturn: ReturnType<typeof readRoundMaximumReturn>,
  expected?: ExpectedRoundExecution,
  stepCap = maxSteps,
) {
  const rules = object(input, "stepLimit cap");
  const limit = u32(rules.stepLimit);
  const cap = rules.cap === null ? null : amount(rules.cap);
  ensure(
    limit >= 1 && limit <= stepCap && cap !== 0n,
    "invalid execution rules",
  );
  if (expected) {
    ensure(
      cap === expected.cap &&
        limit === expected.stepLimit &&
        maximumReturn?.policy.kind === expected.policy?.kind &&
        maximumReturn?.policy.version === expected.policy?.version,
      "Round execution does not match the requested maximum return policy or rules.",
    );
  }
  return { limit, cap };
}

function readSettledEvents(
  input: unknown,
  { limit, cap }: ReturnType<typeof readExecution>,
  maximumReturn: ReturnType<typeof readRoundMaximumReturn>,
  stepCap = maxSteps,
  dimensions?: GridDimensions,
) {
  const continuationCap =
    maximumReturn?.policy.kind === "capped-continuation"
      ? (cap ?? undefined)
      : undefined;
  const ledger = readSeededEvents(
    input,
    continuationCap,
    maximumReturn ? roundAward : amount,
    stepCap,
    dimensions,
  );
  ensure(
    ledger.events.length - (ledger.completion === "hard-cap" ? 2 : 1) <= limit,
    "too many round events",
  );
  verifySettlement(ledger, cap, maximumReturn, continuationCap);
  return ledger;
}

function carriesMaximumReturn(input: unknown) {
  return (
    typeof input === "object" && input !== null && "maximumReturn" in input
  );
}

/**
 * A guarded collection pays its coin sum times the marker count, at once. Only
 * Evaluator 8 rounds, which state their dimensions, can have one.
 */
function verifyMarkerCollects(
  events: ReturnType<typeof readSettledEvents>["events"],
  dimensions: { readonly reels: number; readonly rows: number } | undefined,
) {
  const cells = dimensions ? dimensions.reels * dimensions.rows : 0;
  for (const [at, { payload, sequence }] of events.entries()) {
    if (
      payload.kind !== "grid-transformed" ||
      payload.markerCount === undefined ||
      payload.operation === "symbol-leave"
    )
      continue;
    const subtotal = payload.subtotal ?? 0n;
    const credit = events[at + 1]?.payload;
    ensure(
      payload.operation === "collect" &&
        payload.markerCount > 0 &&
        payload.markerCount <= cells &&
        subtotal > 0n &&
        payload.collected === subtotal * BigInt(payload.markerCount) &&
        credit?.kind === "award-applied" &&
        credit.id === `grid-${sequence}.collection` &&
        credit.requested === payload.collected,
      "Marker collection disagrees with its credit.",
    );
  }
}

export type ForcedFeatureKind =
  "forced-final-spin" | "forced-grid-effects" | "forced-composed";

export function readForcedFeatureTest(
  input: unknown,
  expected: ExpectedRoundExecution,
  kind: ForcedFeatureKind,
) {
  const hasPolicy = carriesMaximumReturn(input);
  const hasSnapshotId =
    typeof input === "object" &&
    input !== null &&
    "snapshotId" in input &&
    input.snapshotId !== undefined;
  const hasRoundCounter =
    typeof input === "object" &&
    input !== null &&
    "roundCounter" in input &&
    input.roundCounter !== undefined;
  const wire = object(
    input,
    `kind${hasSnapshotId ? " snapshotId" : ""}${hasRoundCounter ? " roundCounter" : ""} rules events${hasPolicy ? " maximumReturn" : ""}`,
  );
  ensure(wire.kind === kind, "Invalid forced test response.");
  const roundCounter = hasRoundCounter
    ? readRoundCounterState(wire.roundCounter)
    : undefined;
  const snapshotId = hasSnapshotId ? seededId(wire.snapshotId) : undefined;
  const maximumReturn = readRoundMaximumReturn(wire.maximumReturn);
  ensure(!hasPolicy || maximumReturn, "missing maximum return data");
  const stepCap = kind === "forced-composed" ? maxComposedSteps : maxSteps;
  const execution = readExecution(wire.rules, maximumReturn, expected, stepCap);
  const ledger = readSettledEvents(
    wire.events,
    execution,
    maximumReturn,
    stepCap,
  );
  const forced = new Set<number>();
  if (kind === "forced-grid-effects") {
    verifyGridEffects(ledger, true);
    for (const { sequence, payload } of ledger.events)
      if (
        payload.kind === "grid-transformed" &&
        payload.operation === "forced-grid"
      )
        forced.add(sequence);
  } else if (kind === "forced-composed") {
    for (const { sequence, payload } of ledger.events)
      if (
        payload.kind === "grid-transformed" &&
        payload.operation === "forced-grid"
      )
        forced.add(sequence);
  } else {
    verifyFreeSpins(ledger);
  }
  const firstPayload = ledger.events[0]?.payload;
  const dimensions =
    firstPayload?.kind === "round-started"
      ? firstPayload.dimensions
      : undefined;
  const wagerMode =
    firstPayload?.kind === "round-started" ? firstPayload.wagerMode : undefined;
  verifyMarkerCollects(ledger.events, dimensions);
  if (kind !== "forced-composed") {
    ensure(wagerMode === undefined, "Unexpected wagerMode in round-started.");
  }
  return {
    events: ledger.events,
    maximumReturn,
    forced,
    ...(snapshotId && { snapshotId }),
    ...(roundCounter && { roundCounter }),
    ...(dimensions && { dimensions }),
    ...(wagerMode && { wagerMode }),
  };
}

export function readSeededRound(
  input: unknown,
  expected?: ExpectedRoundExecution,
) {
  const hasPolicy = carriesMaximumReturn(input);
  const hasDimensions =
    typeof input === "object" &&
    input !== null &&
    "dimensions" in input &&
    input.dimensions !== undefined;
  const hasRoundCounter =
    typeof input === "object" &&
    input !== null &&
    "roundCounter" in input &&
    input.roundCounter !== undefined;
  const wire = object(
    input,
    `version streamVersion evaluatorVersion${hasDimensions ? " dimensions" : ""} snapshotId seed wager rules total events${hasRoundCounter ? " roundCounter" : ""}${hasPolicy ? " maximumReturn" : ""}`,
  );
  const maximumReturn = readRoundMaximumReturn(wire.maximumReturn);
  ensure(!hasPolicy || maximumReturn, "missing maximum return data");
  const roundVersion = u32(wire.version);
  ensure(
    roundVersion === 1 || (roundVersion === 2 && hasRoundCounter),
    "unsupported round version",
  );
  const roundCounter = hasRoundCounter
    ? readRoundCounterState(wire.roundCounter)
    : undefined;
  ensure(
    (roundVersion === 2) === (roundCounter !== undefined),
    "round version 2 requires roundCounter state",
  );
  version(wire.streamVersion);
  const evaluator = u32(wire.evaluatorVersion);
  ensure(
    [
      1,
      2,
      independentEvaluatorVersion,
      winRulesVersion,
      freeSpinsVersion,
      topologyEvaluatorVersion,
      gridEffectsVersion,
      composedEvaluatorVersion,
    ].includes(evaluator),
    "unsupported evaluator version",
  );
  const composed = evaluator === composedEvaluatorVersion;
  ensure(
    composed === hasDimensions,
    "Evaluator 8 rounds require explicit grid dimensions",
  );
  const dimensions = hasDimensions
    ? readDimensions(wire.dimensions)
    : undefined;
  const stepCap = composed ? maxComposedSteps : maxSteps;
  ensure(
    /^[0-9a-f]{64}$/.test(seededId(wire.snapshotId)),
    "invalid snapshot identity",
  );
  ensure(
    array(wire.seed, u32, 32).every((byte) => byte <= 255),
    "invalid seed",
  );
  const wager = amount(wire.wager);
  const execution = readExecution(wire.rules, maximumReturn, expected, stepCap);
  const ledger = readSettledEvents(
    wire.events,
    execution,
    maximumReturn,
    stepCap,
    dimensions,
  );
  const { events, total, completion } = ledger;
  const first = events[0];
  const wagerMode =
    first?.payload.kind === "round-started"
      ? first.payload.wagerMode
      : undefined;
  if (composed) {
    ensure(
      first?.payload.kind === "round-started" &&
        first.payload.dimensions !== undefined,
      "Evaluator 8 rounds require dimensions in round-started.",
    );
    const expectedWager = wagerMode ? BigInt(wagerMode.cost) : baseWager;
    ensure(wager === expectedWager, "invalid total wager");
    if (wagerMode?.kind === "ante-bet") {
      ensure(
        wagerMode.id === first.modePath[0],
        "Ante Bet wagerMode id disagrees with round modePath.",
      );
    }
    if (roundCounter !== undefined) {
      ensure(
        first?.payload.kind === "round-started" &&
          first.payload.entryCounter === roundCounter.entry,
        "round-started entryCounter disagrees with roundCounter.entry",
      );
      let lastCounter: number | undefined;
      let sawMystery = false;
      for (const { payload } of events) {
        if (
          payload.kind === "variable-set" &&
          payload.scope === "round" &&
          payload.id === "round-counter" &&
          payload.value.type === "counter"
        ) {
          lastCounter = payload.value.value;
        } else if (
          payload.kind === "grid-transformed" &&
          payload.action === "round-counter-mystery" &&
          payload.operation === "mystery"
        ) {
          ensure(
            payload.drawSequences.length === 0,
            "round-counter-mystery must consume zero draws",
          );
          sawMystery = true;
        }
      }
      ensure(
        lastCounter === roundCounter.exit,
        "round-counter variable disagrees with roundCounter.exit",
      );
      ensure(
        sawMystery === roundCounter.converted,
        "round-counter Mystery transformation disagrees with conversion state",
      );
    } else {
      ensure(
        first?.payload.kind === "round-started" &&
          first.payload.entryCounter === undefined,
        "Unexpected entryCounter in stateless round.",
      );
    }
  } else {
    ensure(roundCounter === undefined, "roundCounter requires Evaluator 8.");
    ensure(
      first?.payload.kind === "round-started" &&
        first.payload.dimensions === undefined,
      "Unexpected dimensions in round-started.",
    );
    ensure(wagerMode === undefined, "Unexpected wagerMode in round-started.");
    ensure(wager === baseWager, "invalid total wager");
  }
  verifyMarkerCollects(events, dimensions);
  const freeSpins = evaluator === freeSpinsVersion;
  const gridEffects = evaluator === gridEffectsVersion;
  if (freeSpins) verifyFreeSpins(ledger);
  if (gridEffects) verifyGridEffects(ledger);
  else if (!composed)
    ensure(
      events.every(({ payload }) => payload.kind !== "grid-transformed"),
      "Unexpected grid transformation.",
    );
  const withRules =
    evaluator === winRulesVersion || evaluator === topologyEvaluatorVersion;
  const weighted =
    evaluator === independentEvaluatorVersion ||
    (withRules && events[17]?.payload.kind === "cells-revealed");
  if (weighted) {
    const draws = events.slice(2, 17);
    const firstDraw = draws[0]?.payload;
    ensure(
      events[1]?.payload.kind === "spin-started" &&
        firstDraw?.kind === "drawn" &&
        firstDraw.bound <= 128 * maxCellWeight &&
        draws.length === 15 &&
        draws.every(
          ({ payload }, cell) =>
            payload.kind === "drawn" &&
            payload.id === `cell-${Math.floor(cell / 3)}-${cell % 3}` &&
            payload.bound === firstDraw.bound,
        ) &&
        events[17]?.payload.kind === "cells-revealed" &&
        events
          .slice(withRules ? 19 : 18, -1)
          .every(({ payload }) => payload.kind === "award-applied"),
      "invalid independent cell ledger",
    );
  } else if (!freeSpins && !gridEffects && !composed) {
    ensure(
      events.every(({ payload }) => payload.kind !== "cells-revealed"),
      "invalid grid source for evaluator",
    );
  }
  const readTotal = maximumReturn ? roundAward : amount;
  ensure(total === readTotal(wire.total), "round total disagrees with events");
  const traces = events.filter(
    ({ payload }) => payload.kind === "win-rules-evaluated",
  );
  if (withRules) {
    const reveal = weighted ? 17 : 7;
    const grid = events[reveal]?.payload;
    if (!weighted) {
      const draws = events.slice(2, 7);
      ensure(
        events[1]?.payload.kind === "spin-started" &&
          grid?.kind === "grid-revealed" &&
          draws.length === 5 &&
          draws.every(
            ({ payload }, reel) =>
              payload.kind === "drawn" &&
              payload.id === "reel-" + reel &&
              payload.bound <= 4096 &&
              payload.value === grid.stops[reel],
          ),
        "Invalid cyclic Win Rules ledger.",
      );
    }
    const trace = traces[0];
    ensure(
      traces.length === 1 &&
        trace?.payload.kind === "win-rules-evaluated" &&
        trace.sequence === reveal + 1,
      "Missing Win Rules trace after the grid reveal.",
    );
    const winners = trace.payload.candidates.filter(
      ({ disposition }) => disposition === "accepted",
    );
    const credits = events.slice(trace.sequence + 1, -1);
    ensure(
      (completion === "finished"
        ? credits.length === winners.length
        : credits.length <= winners.length) &&
        credits.every(
          ({ payload }, index) =>
            payload.kind === "award-applied" &&
            payload.id === winners[index]?.id &&
            payload.requested === winners[index]?.amount,
        ),
      "Win Rules credits disagree with the accepted trace.",
    );
  } else if (!freeSpins && !gridEffects && !composed) {
    ensure(
      traces.length === 0,
      "Unexpected Win Rules trace for this evaluator.",
    );
  }
  return {
    events,
    wager,
    maximumReturn,
    ...(roundCounter && { roundCounter }),
    ...(dimensions && { dimensions }),
    ...(wagerMode && { wagerMode }),
  };
}

function verifySettlement(
  { events, total, completion }: ReturnType<typeof readSeededEvents>,
  cap: bigint | null,
  maximumReturn: ReturnType<typeof readRoundMaximumReturn>,
  continuationCap?: bigint,
) {
  if (maximumReturn) {
    const { policy, rawAward, creditedAward, poolEligible } = maximumReturn;
    let raw = 0n;
    for (const { payload, delta } of events) {
      if (payload.kind !== "award-applied") continue;
      raw += payload.requested;
      ensure(
        continuationCap !== undefined || payload.requested === delta,
        "award credit disagrees with maximum return policy",
      );
    }
    ensure(
      completion === "finished" &&
        raw === rawAward &&
        total === creditedAward &&
        poolEligible ===
          (policy.kind !== "pool-exclusion" || cap === null || raw <= cap),
      "round disagrees with maximum return evidence",
    );
    return;
  }
  if (completion === "hard-cap") {
    const credit = events.at(-2);
    ensure(
      cap === total && credit?.payload.kind === "award-applied",
      "missing hard-cap award event",
    );
  } else {
    ensure(cap === null || total < cap, "round exceeded the hard cap");
  }
  for (const event of events) {
    if (
      event.payload.kind === "award-applied" &&
      event.delta < event.payload.requested
    ) {
      ensure(
        event === events.at(-2) && completion === "hard-cap",
        "unexpected partial award",
      );
    }
  }
}

export function readSeededLedger(input: unknown) {
  return readSeededRound(input).events;
}
