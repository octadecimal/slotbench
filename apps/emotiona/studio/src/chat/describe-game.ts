import {
  conversionSpins,
  conversionStageMarkers,
  conversionStageSpins,
  conversionTriggerMarkers,
} from "../round-contract/composed";
import { resolveActiveTargets } from "../model/active-targets";
import { buildAllocationLedger } from "../model/lines-allocation";
import { activeLines, draftDimensions } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";
import { mixHitRate } from "../model/live-mix";
import { multiplier, percent } from "../model/live-mix-display";
import { readPayCell } from "../model/paytable-model";
import { cellWeightRows } from "../model/reel-source";
import { detectVolatilityProfile } from "../model/volatility-profiles";
import {
  evaluateNaturalBaseLines,
  isClassicWinRules,
} from "../targets/game-synthesizer";
import { limits } from "./contract-files";
import { chatVersion } from "./contract";
import type {
  ChatRequest,
  Exchange,
  GameDescription,
  RetryReason,
} from "./contract";
import { characters, readRequest } from "./validate";

export interface DescribedGame {
  readonly game: GameDescription;
  /** The draft's symbol ID for each reference the model may use. */
  readonly symbolIds: ReadonlyMap<string, string>;
}

function paytable(draft: LinesDraft, symbol: LinesSymbol) {
  const awards = draft.awards
    .filter(({ symbolId }) => symbolId === symbol.id)
    .sort((left, right) => left.count - right.count);
  return {
    pays: awards.map((award) => `${award.count}=${award.multiplier}`).join(" "),
    locked: awards
      .filter((award) => readPayCell(draft, award).policy === "Locked")
      .map(({ count }) => count),
  };
}

function stops(draft: LinesDraft): GameDescription["stops"] {
  if (draft.source === "independent") {
    const weights = new Map(cellWeightRows(draft));
    return {
      source: "independent",
      counts: [draft.symbols.map(({ id }) => weights.get(id) ?? 0)],
    };
  }
  return {
    source: "strips",
    counts: draft.strips.map((strip) => {
      const counts = new Map<string, number>();
      for (const id of strip) counts.set(id, (counts.get(id) ?? 0) + 1);
      return draft.symbols.map(({ id }) => counts.get(id) ?? 0);
    }),
  };
}

export function targets(draft: LinesDraft): GameDescription["targets"] {
  const { mix, wager } = resolveActiveTargets(draft);
  try {
    const ledger = buildAllocationLedger(mix, wager);
    return {
      rtp: percent(ledger.contribution),
      hitRate: percent(mixHitRate(ledger)),
      volatility: detectVolatilityProfile(mix, wager),
      maxWin: multiplier(mix.cap),
    };
  } catch {
    return null;
  }
}

const rounded = (value: number) => Math.round(value * 10_000) / 10_000;

/** Studio measures only five reels of three rows with line wins at once. */
function figures(draft: LinesDraft): GameDescription["figures"] {
  const { reels, rows } = draftDimensions(draft);
  const lineWins =
    draft.winRules === undefined ||
    (draft.winRules.layout === undefined &&
      draft.winRules.rules.every(({ kind }) => kind === "line"));
  if (reels !== 5 || rows !== 3 || !lineWins) return null;
  if (activeLines(draft.lines).length === 0) return null;
  const metrics = evaluateNaturalBaseLines(draft);
  return {
    rtp: rounded(metrics.rtp),
    hitRate: rounded(metrics.hitRate),
    volatility: rounded(metrics.sigma),
    estimate:
      draft.freeSpins !== undefined ||
      draft.holdSpin !== undefined ||
      draft.gridEffects !== undefined ||
      !isClassicWinRules(draft.winRules),
  };
}

/**
 * The compact description of the open game that a request carries. Symbols go
 * by short references, so no ID from a game file reaches the model.
 *
 * Scope limitation: the v1 shared chat `GameDescription` JSON schema represents
 * `wins` as rule-kind tags (so `payOnce` Ways appears as `"ways"`) and
 * `features.gridEffects` as a boolean (so `untilNoWin` cascades appear as
 * `true`). `figures()` already returns `null` for Ways drafts, so instant
 * line-only figures are never misreported for `payOnce` / `untilNoWin` games.
 */
export function describeGame(
  draft: LinesDraft,
  name: string | null,
): DescribedGame {
  const { reels, rows } = draftDimensions(draft);
  const { freeSpins, holdSpin, modeOverrides } = draft;
  const ownPaytable = (modeId: string) =>
    modeOverrides?.[modeId]?.paytable !== undefined;
  const symbols = draft.symbols.map((symbol, index) => ({
    ref: `s${index + 1}`,
    symbol,
  }));
  const game: GameDescription = {
    name: name === null ? null : { untrusted: name },
    reels,
    rows,
    wins: [
      ...new Set<GameDescription["wins"][number]>(
        draft.winRules?.rules.map(({ kind }) => kind) ?? ["line"],
      ),
    ],
    lines: activeLines(draft.lines).length,
    symbols: symbols.map(({ ref, symbol }) => ({
      ref,
      name: { untrusted: symbol.name },
      tier: symbol.tier,
      enabled: symbol.enabled,
      ...paytable(draft, symbol),
    })),
    stops: stops(draft),
    features: {
      freeSpins: freeSpins
        ? {
            // A conversion adds spins at every stage of collected markers.
            ...(freeSpins.conversion
              ? {
                  trigger: conversionTriggerMarkers,
                  spins: conversionSpins,
                  retrigger: conversionStageMarkers,
                  retriggerSpins: conversionStageSpins,
                }
              : {
                  trigger: freeSpins.entryThreshold,
                  spins: freeSpins.initialSpins,
                  retrigger: freeSpins.retriggerThreshold,
                  retriggerSpins: freeSpins.retriggerSpins,
                }),
            ownPaytable: ownPaytable(freeSpins.modeId),
          }
        : null,
      holdSpin: holdSpin
        ? {
            trigger: holdSpin.entryThreshold,
            spins: holdSpin.initialSpins,
            ownPaytable: ownPaytable(holdSpin.modeId),
          }
        : null,
      gridEffects: draft.gridEffects !== undefined,
    },
    targets: targets(draft),
    figures: figures(draft),
  };
  return {
    game,
    symbolIds: new Map(symbols.map(({ ref, symbol }) => [ref, symbol.id])),
  };
}

export interface MessageInput {
  readonly message: string;
  readonly history: readonly Exchange[];
  readonly open: {
    readonly draft: LinesDraft;
    readonly name: string | null;
  } | null;
  readonly source: ChatRequest["source"];
  readonly retry: RetryReason | null;
}

export type BuiltRequest =
  | {
      readonly ok: true;
      readonly body: string;
      readonly request: ChatRequest;
      readonly symbolIds: ReadonlyMap<string, string>;
    }
  | {
      readonly ok: false;
      readonly problem: "invalid-request" | "message-too-long" | "too-large";
    };

/** A lone surrogate would reach the service as JSON it can't read. */
const wellFormed = (_: string, value: unknown) =>
  typeof value === "string"
    ? value.replace(/\p{Surrogate}/gu, "\uFFFD")
    : value;

const cut = (text: string, length: number) =>
  characters(text) > length ? [...text].slice(0, length).join("") : text;

/**
 * The body to send for one message. The oldest exchanges give way to the size
 * limit, and a game that does not fit alone is refused.
 */
export function buildRequest(input: MessageInput): BuiltRequest {
  const described = input.open
    ? describeGame(input.open.draft, input.open.name)
    : undefined;
  let history = input.history
    .slice(-limits.exchanges)
    .map(({ message, reply }) => ({
      message: cut(message, limits.messageCharacters),
      reply: cut(reply, limits.replySummaryCharacters),
    }));
  for (;;) {
    const body = JSON.stringify(
      {
        version: chatVersion,
        source: input.source,
        message: input.message,
        history,
        game: described?.game ?? null,
        retry: input.retry,
      } satisfies ChatRequest,
      wellFormed,
    );
    const read = readRequest(body);
    if (read.ok)
      return {
        ok: true,
        body,
        request: read.request,
        symbolIds: described?.symbolIds ?? new Map(),
      };
    if (read.problem !== "too-large" || history.length === 0)
      return { ok: false, problem: read.problem };
    history = history.slice(1);
  }
}
