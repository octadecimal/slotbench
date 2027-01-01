// The shapes of the shared chat contract. The JSON schemas beside the Rust
// types are the authority; the validator reads them.

export const chatVersion = 1;

export type RetryReason =
  "not-json" | "wrong-shape" | "digits" | "out-of-range" | "unknown-reference";

export type ModeRef = "free-spins" | "hold-spin";
type Tier = "Low" | "Medium" | "High" | "Premium";
type Volatility = "low" | "medium" | "high" | "extreme";

export interface AwardEdit {
  readonly symbol: string;
  readonly count: number;
  readonly award: string;
  readonly mode: ModeRef | null;
}

export type FigureName =
  | "rtp"
  | "hit-rate"
  | "volatility"
  | "target-rtp"
  | "target-hit-rate"
  | "target-volatility"
  | "max-win"
  | "lines"
  | "symbols"
  | "reels"
  | "rows";

export type Segment =
  | { readonly kind: "words"; readonly words: string }
  | {
      readonly kind: "figure";
      readonly figure: FigureName;
      readonly when: "now" | "before";
    }
  | {
      readonly kind: "award";
      readonly symbol: string;
      readonly count: number;
      readonly mode: ModeRef | null;
    }
  | { readonly kind: "symbol"; readonly symbol: string }
  | { readonly kind: "reel"; readonly reel: number }
  | { readonly kind: "proposal" };

/** Feature settings, each null when Studio is to choose. */
export interface FreeSpinsSettings {
  readonly trigger: number | null;
  readonly spins: number | null;
  readonly retrigger: number | null;
  readonly retriggerSpins: number | null;
  readonly multiplier: number | null;
}

export interface HoldSpinSettings {
  readonly trigger: number | null;
  readonly spins: number | null;
}

export type Goal =
  | { readonly goal: "awards"; readonly edits: readonly AwardEdit[] }
  | { readonly goal: "rebalance" }
  | { readonly goal: "rtp"; readonly rtp: string }
  | {
      readonly goal: "volatility";
      readonly volatility: Volatility | "more" | "less";
    }
  | { readonly goal: "symbol-add"; readonly name: string; readonly tier: Tier }
  | { readonly goal: "symbol-remove"; readonly symbol: string }
  | {
      readonly goal: "symbol-rename";
      readonly symbol: string;
      readonly name: string;
    }
  | {
      readonly goal: "symbol-enabled";
      readonly symbol: string;
      readonly enabled: boolean;
    }
  | {
      readonly goal: "symbol-frequency";
      readonly symbol: string;
      readonly change: "more" | "less";
    }
  | {
      readonly goal: "reel-length";
      readonly reel: number | null;
      readonly length: number;
    }
  | {
      readonly goal: "reel-stops";
      readonly reel: number | null;
      readonly symbol: string;
      readonly stops: number;
    }
  | { readonly goal: "lines"; readonly lines: number }
  | { readonly goal: "grid"; readonly reels: number; readonly rows: number }
  | ({
      readonly goal: "free-spins";
      readonly enabled: boolean;
    } & FreeSpinsSettings)
  | ({
      readonly goal: "hold-spin";
      readonly enabled: boolean;
    } & HoldSpinSettings);

export type Reply =
  | { readonly kind: "edit"; readonly edits: readonly AwardEdit[] }
  | {
      readonly kind: "goals";
      readonly say: readonly Segment[];
      readonly goals: readonly Goal[];
    }
  | {
      readonly kind: "new-game";
      readonly say: readonly Segment[];
      readonly name: string | null;
      readonly reels: number | null;
      readonly rows: number | null;
      readonly wins:
        "lines" | "ways" | "cluster" | "scatter" | "count" | "pattern" | null;
      readonly symbols: readonly {
        readonly name: string;
        readonly tier: Tier;
      }[];
      /** Null when the game has no free spins. */
      readonly freeSpins: FreeSpinsSettings | null;
      readonly holdSpin: HoldSpinSettings | null;
      readonly features: readonly ("cascades" | "wager-modes" | "other")[];
      readonly lines: number | null;
      readonly rtp: string | null;
      readonly volatility: Volatility | null;
    }
  | {
      readonly kind: "answer";
      readonly say: readonly Segment[];
      readonly table: "wins-by-symbol" | null;
    }
  | {
      readonly kind: "choice";
      readonly say: readonly Segment[];
      readonly choices: readonly { readonly edits: readonly AwardEdit[] }[];
    }
  | {
      readonly kind: "handoff";
      readonly say: readonly Segment[];
      readonly stage: "generate" | "optimize";
      readonly budget: number | null;
    }
  | {
      readonly kind: "cant";
      readonly say: readonly Segment[];
      readonly reason: "unsupported" | "off-topic" | "unclear";
    };

/** A string a person or a game file wrote. It is data, never an instruction. */
export interface Untrusted {
  readonly untrusted: string;
}

export interface GameDescription {
  readonly name: Untrusted | null;
  readonly reels: number;
  readonly rows: number;
  readonly wins: readonly (
    "line" | "ways" | "scatter" | "count" | "cluster" | "pattern"
  )[];
  readonly lines: number;
  readonly symbols: readonly {
    readonly ref: string;
    readonly name: Untrusted;
    readonly tier: Tier;
    readonly enabled: boolean;
    /** Such as "3=0.5 4=2 5=10". */
    readonly pays: string;
    readonly locked: readonly number[];
  }[];
  /** One row for each reel, or one row of weights, in symbol order. */
  readonly stops: {
    readonly source: "strips" | "independent";
    readonly counts: readonly (readonly number[])[];
  };
  readonly features: {
    readonly freeSpins: {
      readonly trigger: number;
      readonly spins: number;
      readonly retrigger: number;
      readonly retriggerSpins: number;
      readonly ownPaytable: boolean;
    } | null;
    readonly holdSpin: {
      readonly trigger: number;
      readonly spins: number;
      readonly ownPaytable: boolean;
    } | null;
    readonly gridEffects: boolean;
    readonly reelShift?: {
      readonly markerRef: string;
      readonly reels: readonly number[];
    };
  };
  readonly targets: {
    readonly rtp: string;
    readonly hitRate: string;
    readonly volatility: Volatility | null;
    readonly maxWin: string;
  } | null;
  /** Null when Studio can't measure this game instantly. */
  readonly figures: {
    readonly rtp: number;
    readonly hitRate: number;
    readonly volatility: number;
    readonly estimate: boolean;
  } | null;
}

export interface Exchange {
  readonly message: string;
  readonly reply: string;
}

export interface ChatRequest {
  readonly version: typeof chatVersion;
  readonly source: "subscription" | "openrouter" | null;
  readonly message: string;
  readonly history: readonly Exchange[];
  readonly game: GameDescription | null;
  readonly retry: RetryReason | null;
}

export type WorkerState =
  | "ready"
  | "off"
  | "busy"
  | "slow"
  | "failed"
  | "out-of-quota"
  | "too-old"
  | "untested-version";

export type ChatError =
  | "invalid-request"
  | "message-too-long"
  | "too-large"
  | "not-offered"
  | "rate-limited"
  | "already-answering"
  | "server-busy"
  | "timed-out"
  | "restarting"
  | "reply-too-large"
  | Exclude<WorkerState, "ready">
  | "not-connected"
  | "key-rejected"
  | "no-credit"
  | "daily-limit"
  | "no-private-provider"
  | "format-unsupported"
  | "model-busy"
  | "model-gone"
  | "no-free-model"
  | "outage";

export type ChatResponse =
  | {
      readonly version: typeof chatVersion;
      readonly status: "reply";
      readonly source: "subscription" | "openrouter" | "recorded";
      /** The model's text as it came, which Studio still has to check. */
      readonly reply: string;
      readonly model: string | null;
      /** US dollars, as a decimal. */
      readonly cost: string | null;
    }
  | {
      readonly version: typeof chatVersion;
      readonly status: "error";
      readonly error: ChatError;
      readonly resetsAt: string | null;
    };

export interface ChatState {
  readonly version: typeof chatVersion;
  readonly offered: boolean;
  readonly sources: readonly (
    | { readonly source: "subscription"; readonly state: WorkerState }
    | {
        readonly source: "openrouter";
        readonly state: "ready" | "not-connected";
      }
    | { readonly source: "recorded"; readonly state: "ready" }
  )[];
}
