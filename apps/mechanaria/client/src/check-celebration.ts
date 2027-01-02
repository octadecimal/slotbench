/**
 * Browserless celebration check for Mechanaria games.
 *
 * What the check compares:
 * - Everything `StandInStage.snapshot()` holds (stage flags, active clips minus `play`,
 *   per-scene look, lifted symbols, and every element's layout, pose, reels, and attachments),
 *   every started clip request (normalized only for round-relative `start`), and every
 *   started/playing sound — symmetrically against a matching losing round across `spin` and
 *   `win` through `idle + 2,000 ms`.
 * - Allowed differences: (1) plain boxes on highlight elements (exact cell geometry, constant
 *   color, continuous visibility, single fade-in <= 160 ms, then full strength without a dim,
 *   monotonic leave; non-box drawings compared as an ordered list; none at all where the
 *   highlight's `quiet` is `amount`, and no wait for one), (2) win amount (empty
 *   until boxes finish, then formatted amount at rest scale/look), (3) balance (pre/post-pay
 *   at rest scale/look), and (4) button opacities seen in the losing round (equal at idle).
 * - Not checked: rendered pixels (covered by browser tests) and individual voice identity when
 *   two overlapping voices of the same sound ID play and one stops.
 */
import type {
  Json,
  Library,
  ModelReader,
  ReferenceTarget,
} from "mechanaria-engine-core/contract";
import type { Game, Page } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import {
  blocksOf,
  orchestrationsIn,
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
} from "mechanaria-engine-core/graph";
import { formatMoney } from "mechanaria-engine-core/money";
import { clock } from "mechanaria-engine-core/systems/clock";
import { assets } from "mechanaria-engine-core/systems/frontend/assets";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { input } from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import {
  stage,
  tallClip,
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
import { createPageResult, money, resultText } from "./page-readout.ts";
import { registry } from "./registry.ts";
import { makeLossFrom, scaleRound } from "./scale-round.ts";

export interface CelebrationCheckInput {
  readonly game: Game;
  readonly scene: Scene;
  readonly rounds: ReadonlyMap<string, RecordedRound>;
  readonly math?: { readonly rounds: readonly RecordedRound[] };
  /** A game with the shared interface may show the won amount on its page alone. */
  readonly page?: Pick<Page, "controls"> | undefined;
  readonly extraLibraries?: readonly Library[];
}

/** Whether any symbol is darker or lighter than its picture, or not its own size. */
const dimsOrEnlarges = (state: ElementSnapshot["symbolWin"]) =>
  state !== undefined &&
  (state.sheetOpacity > 0 ||
    (state.othersBrightness ?? 1) < 1 ||
    state.nonWinnerScale !== 1 ||
    state.winners.some(
      (w) => w.brightness < 1 || (w.light ?? 0) > 0 || (w.scale ?? 1) !== 1,
    ));

const elementAt = (snapshot: StageSnapshot, key: string) => {
  const [scene, el] = key.split(".");
  return scene && el ? snapshot.scenes[scene]?.elements[el] : undefined;
};

const near = (a: number, b: number) => Math.abs(a - b) <= 1e-3;

function acceptedWins(round: RecordedRound) {
  return round.events.flatMap((e) =>
    e.payload.kind === "win-rules-evaluated"
      ? e.payload.candidates.filter((c) => c.disposition === "accepted")
      : [],
  );
}

function firstAboveBetEvalIndex(round: RecordedRound): number | undefined {
  const wager = BigInt(round.wager);
  const cap = round.rules.cap === null ? null : BigInt(round.rules.cap);
  let running = 0n;
  for (let i = 0; i < round.events.length; i += 1) {
    const event = round.events[i]!;
    if (event.payload.kind === "win-rules-evaluated") {
      let projected = running;
      for (const c of event.payload.candidates) {
        if (c.disposition !== "accepted") continue;
        const requested = BigInt(c.amount);
        if (cap === null) {
          projected += requested;
        } else {
          const left = cap - projected;
          if (left > 0n) projected += requested < left ? requested : left;
        }
      }
      if (projected > wager) return i;
    } else if (event.payload.kind === "award-applied") {
      running = BigInt(event.runningTotal);
    }
  }
  return undefined;
}

function hasQuietBeginning(round: RecordedRound): boolean {
  if (BigInt(round.total) <= BigInt(round.wager)) return false;
  const firstEval = round.events.findIndex(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  if (firstEval < 0) return false;
  const firstAbove = firstAboveBetEvalIndex(round);
  return firstAbove !== undefined && firstAbove > firstEval;
}

/**
 * Takes the time in the loop of a clip, or after a clip that ends, out of an open reel.
 * A reel that still opens keeps its time. This is for two runs that are no longer at
 * the same moment: at the same moment the times must be the same.
 */
function withoutLoopTime(
  one: ElementSnapshot["reels"][number]["attached"][number],
  clips: Scene["clips"],
) {
  if (!("state" in one) || !one.state?.clip) return one;
  const { row, time } = one.state.clip;
  if (time === undefined) return one;
  const opensAt = [one.tall, one.beneath]
    .filter((element) => element !== undefined)
    .map((element) => tallClip(clips, element, row)?.opensAt);
  // What has no clip takes the time of the opening, which the picture has risen by.
  const opens =
    opensAt.some((at) => at !== undefined && time < at) ||
    (opensAt.includes(undefined) && one.state.rise < 1);
  return opens ? one : { ...one, state: { ...one.state, clip: { row } } };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  // Two runs that do the same at different times round their numbers differently.
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) < 1e-9;
  }
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => sameValue(v, b[i]))
    );
  }
  const ar = a as Readonly<Record<string, unknown>>;
  const br = b as Readonly<Record<string, unknown>>;
  const ak = Object.keys(ar).filter((k) => ar[k] !== undefined);
  const bk = Object.keys(br).filter((k) => br[k] !== undefined);
  return ak.length === bk.length && ak.every((k) => sameValue(ar[k], br[k]));
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const rec = value as Readonly<Record<string, unknown>>;
  return `{${Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(rec[k])}`)
    .join(",")}}`;
}

function reportDiff(
  fail: (msg: string) => void,
  name: string,
  a: readonly string[],
  b: readonly string[],
  quietNote = "",
) {
  const counts = new Map<string, number>();
  for (const item of b) counts.set(item, (counts.get(item) ?? 0) + 1);
  for (const item of a) {
    const n = counts.get(item) ?? 0;
    if (n > 0) counts.set(item, n - 1);
    else fail(`${name} in quiet only${quietNote}: ${item}`);
  }
  for (const [item, n] of counts) {
    if (n > 0) fail(`${name} in loss only: ${item}`);
  }
}

const betLevelsOf = (game: Game): string[] => {
  const op = game.backend.children["operator"];
  const raw = op && "settings" in op ? op.settings["betLevels"] : undefined;
  return typeof raw === "string"
    ? raw.split(/\s+/).filter(Boolean)
    : ["100", "200", "500", "1000"];
};

const stripPlay = (value: Json): Json =>
  Array.isArray(value)
    ? (value as readonly Json[]).map((item): Json =>
        item && typeof item === "object" && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).filter(([k]) => k !== "play"),
            )
          : item,
      )
    : value;

function requestsRound(parent: ResolvedGroup, mod: ResolvedModule): boolean {
  const name = Object.entries(parent.children).find(([, c]) => c === mod)?.[0];
  return orchestrationsIn(parent).some((e) => {
    const on = e.orchestration.on;
    return (
      e.group === parent &&
      on !== undefined &&
      "target" in on &&
      on.target === name &&
      on.event === "pressed" &&
      blocksOf(e).some(
        ({ block }) =>
          block.block === "call" &&
          block.target === "network" &&
          block.trigger === "requestRound",
      )
    );
  });
}

function inspectResolved(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  libraries: readonly Library[],
  /** Whether symbols fall in the game's math, where a highlight's `auto` shows boxes. */
  falls: boolean,
) {
  const systems = [stage, assets, audio, input, network, clock].map(
    (s) => s.descriptor,
  );
  const { top } = resolveGraph(
    game,
    "frontend",
    { libraries, systems, engineFields },
    scenes,
  );
  const reelsCellsByScene = new Map<string, string>();
  const highlightElements = new Set<string>();
  // Those of them where every highlight asks for the amount alone: no box in any frame.
  const amountElements = new Set<string>();
  const boxElements = new Set<string>();
  const winReadoutElements = new Set<string>();
  const balanceReadoutElements = new Set<string>();
  const buttonElements = new Set<string>();
  const extraRules = new Set<string>();
  /** The sounds that the game gives a win. */
  const winSounds = new Set<string>();
  const addSound = (ref: ReferenceTarget | undefined) => {
    if (ref && "sound" in ref) winSounds.add(ref.sound);
  };
  /** The sounds that a reel stops with, which a fall plays too. */
  const stopSounds = new Set<string>();
  let spinButton: { scene: string; element: string } | undefined;
  let fallbackButton: { scene: string; element: string } | undefined;

  const add = (set: Set<string>, ref: ReferenceTarget | undefined) => {
    if (ref && "scene" in ref) set.add(`${ref.scene}.${ref.element}`);
  };
  const walk = (group: ResolvedGroup) => {
    for (const child of Object.values(group.children)) {
      if (!("library" in child)) {
        walk(child);
        continue;
      }
      const lib = child.library.descriptor.name;
      const ref = child.references;
      if (lib === "mechanaria-reels-frontend") {
        const stop = ref["stopSound"];
        if (stop && "sound" in stop) stopSounds.add(stop.sound);
        const cells = ref["cells"] ?? ref["root"];
        if (cells && "scene" in cells) {
          reelsCellsByScene.set(cells.scene, cells.element);
        }
      } else if (lib === "mechanaria-win-highlight-frontend") {
        add(highlightElements, ref["cells"] ?? ref["root"]);
        addSound(ref["sound"]);
        add(
          child.settings["quiet"] === "amount" ||
            ((child.settings["quiet"] ?? "auto") === "auto" && !falls)
            ? amountElements
            : boxElements,
          ref["cells"] ?? ref["root"],
        );
      } else if (lib === "mechanaria-counter-frontend") {
        add(winReadoutElements, ref["value"] ?? ref["root"]);
        addSound(ref["winSound"]);
        addSound(ref["bigWinSound"]);
      } else if (
        lib === "mechanaria-label-frontend" &&
        child.settings["format"] !== "none" &&
        child.settings["shows"] === "shown.balance"
      ) {
        add(balanceReadoutElements, ref["value"] ?? ref["root"]);
      } else if (lib === "mechanaria-button-frontend") {
        add(buttonElements, ref["root"]);
        add(buttonElements, ref["face"]);
        const root = ref["root"];
        if (root && "scene" in root) {
          const btn = { scene: root.scene, element: root.element };
          if (requestsRound(group, child)) spinButton = btn;
          else if (!fallbackButton && child.settings["step"] === "none") {
            fallbackButton = btn;
          }
        }
      }
    }
  };
  walk(top);

  for (const orch of orchestrationsIn(top)) {
    for (const { block } of blocksOf(orch)) {
      if (block.block !== "if" || block.condition.is !== "equal") continue;
      const { left, right } = block.condition;
      const [a, b] = "from" in left ? [left, right] : [right, left];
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
  const contradictions = [...amountElements].filter((key) =>
    boxElements.has(key),
  );
  for (const key of contradictions) amountElements.delete(key);
  return {
    reelsCellsByScene,
    highlightElements,
    amountElements,
    contradictions,
    winReadoutElements,
    balanceReadoutElements,
    buttonElements,
    // Absent for a game with no button, as with the shared interface.
    spinButton: spinButton ?? fallbackButton,
    extraRules: [...extraRules],
    winSounds,
    stopSounds,
  };
}

type ResolvedParts = ReturnType<typeof inspectResolved> & {
  /** The scene has no display for the won amount, so the check reads the page's. */
  readonly readsPage: boolean;
};

function selectRepresentativeRounds(
  pool: readonly RecordedRound[],
  extraRules: readonly string[],
) {
  const winning = pool.filter(
    (r) =>
      r.total !== "0" &&
      r.events.some((e) => e.payload.kind === "award-applied"),
  );
  if (winning.length === 0) return [];
  const chosen: {
    readonly label: string;
    readonly combo: string;
    readonly round: RecordedRound;
    readonly overrideRuleId?: string;
  }[] = [];
  const seenCombos = new Set<string>();
  const seenKinds = new Set<string>();
  const seenRules = new Set<string>();

  for (const round of winning) {
    const accepted = acceptedWins(round);
    if (accepted.length === 0) continue;
    const combo = accepted
      .map((c) => c.ruleId)
      .sort()
      .join("+");
    const kinds = accepted.map(
      (c) => `${c.ruleId}:${c.symbolId}:${c.lineId ?? ""}`,
    );
    const isNewCombo = !seenCombos.has(combo);
    const newKind = kinds.find((k) => !seenKinds.has(k));
    if (!isNewCombo && !newKind) continue;
    seenCombos.add(combo);
    for (const k of kinds) seenKinds.add(k);
    for (const c of accepted) seenRules.add(c.ruleId);
    chosen.push({
      label: isNewCombo ? `${combo} (${accepted[0]!.symbolId})` : newKind!,
      combo,
      round,
    });
  }
  for (const ruleId of extraRules) {
    if (seenRules.has(ruleId)) continue;
    chosen.push({
      label: ruleId,
      combo: ruleId,
      round: winning[0]!,
      overrideRuleId: ruleId,
    });
  }
  return chosen;
}

function plainBoxFault(
  shape: Shape,
  expected: readonly { readonly cellKey: string; readonly cell: Box }[],
): { fault: string } | { cellKey: string; color: string; opacity: number } {
  if (shape.shape !== "rectangle") return { fault: `shape "${shape.shape}"` };
  if (typeof shape.line !== "string") {
    return { fault: "gradient or missing line" };
  }
  if (shape.blend !== undefined && shape.blend !== "normal") {
    return { fault: `blend "${shape.blend}"` };
  }
  for (const prop of ["fill", "shadow", "openings", "dash", "clip"] as const) {
    if (shape[prop] !== undefined) return { fault: prop };
  }
  const match = expected.find(({ cell }) => {
    const lw = Math.min(cell.width, cell.height) * 0.05;
    return (
      near(shape.x, cell.x + lw) &&
      near(shape.y, cell.y + lw) &&
      near(shape.width, cell.width - 2 * lw) &&
      near(shape.height, cell.height - 2 * lw) &&
      near(shape.corner ?? 0, 2 * lw) &&
      near(shape.lineWidth ?? 0, lw)
    );
  });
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

interface BoxTrack {
  readonly firstAtMs: number;
  lastOpacity: number;
  phase: "rising" | "standing" | "leaving";
  reachedFull: boolean;
  left: boolean;
}

type Prelude = {
  readonly round: RecordedRound;
  readonly mode: "celebrate" | "mid-boxes" | "early-loss";
};

/** Asks for a round, or skips the one that is shown. */
function pressSpin(
  input: ReturnType<typeof openHeadlessGame>["input"],
  { spinButton }: ResolvedParts,
) {
  if (spinButton) input.press(spinButton);
  else input.pressSpace();
}

/** What the interface shows of the result, for a scene that has no display for it. */
function pageReader(
  model: Pick<ModelReader, "read">,
  targets: Parameters<typeof createPageResult>[1],
) {
  const result = createPageResult(model, targets);
  return () => {
    const { shownWin, word, counting } = result();
    return { ...resultText(shownWin, word), counting };
  };
}

async function runSingleRound(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  parts: ResolvedParts,
  libraries: readonly Library[],
  round: RecordedRound,
  minWinSteps?: number,
  prelude?: Prelude,
  answer?: {
    /** How long after the press the answer to the round comes. */
    readonly ms?: number;
    /** The spin is refused, and there is no round. */
    readonly refused?: boolean;
  },
) {
  const betLevels = betLevelsOf(game);
  const defaultBet = betLevels[0] ?? "100";
  const session = {
    sessionId: "a".repeat(32),
    balance: "100000",
    currency: "EUR",
    language: "en",
    rules: {
      betLevels,
      minimumSpinMs: 0,
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  };
  const queue = prelude ? [prelude.round, round] : [round];
  let queueIndex = 0;
  let runningBalance = 100_000n;

  const {
    network,
    engine,
    input,
    audio,
    stage,
    clock,
    failures,
    model,
    read,
    graph,
  } = openHeadlessGame({
    game,
    scenes,
    libraries,
    reelsCellsByScene: parts.reelsCellsByScene,
    post: (path, message) => {
      if (path === "/api/session") return Promise.resolve(session);
      const req = message as Readonly<Record<string, unknown>>;
      const bet = typeof req["bet"] === "string" ? req["bet"] : defaultBet;
      const served = queue[Math.min(queueIndex++, queue.length - 1)]!;
      const requestId =
        typeof req["requestId"] === "string" ? req["requestId"] : "";
      // The rounds before it are answered at once.
      const isLast = queueIndex >= queue.length;
      const refused = isLast && answer?.refused === true;
      const win = toMinorUnits(served.total, bet, served.wager) ?? "0";
      if (!refused) {
        runningBalance = runningBalance - BigInt(bet) + BigInt(win);
      }
      const given = {
        requestId,
        bet,
        balance: String(runningBalance),
        ...(refused
          ? { outcome: "refused" }
          : { outcome: "settled", round: served }),
      };
      const ms = isLast ? (answer?.ms ?? 0) : 0;
      if (ms === 0) return Promise.resolve(given);
      return new Promise((resolve) => {
        clock.system.after(ms, () => resolve(given));
      });
    },
  });

  const page = parts.readsPage
    ? pageReader(model, graph.scope.targets)
    : undefined;

  const stepUntil = async (max: number, stop: () => boolean) => {
    for (let i = 0; i < max; i++) {
      await settleMicrotasks(24);
      if (stop()) return;
      clock.advance(16);
    }
  };
  const spinAndStart = async () => {
    pressSpin(input, parts);
    await stepUntil(200, () => read("lifecycle") === "presenting");
  };

  network.start(engine);
  await stepUntil(100, () => read("lifecycle") === "idle");
  const restSnapshot = stage.snapshot();
  const highlightGrids = new Map<string, readonly (readonly Box[])[]>();
  for (const key of parts.highlightElements) {
    const [scene, element] = key.split(".");
    if (scene && element) {
      highlightGrids.set(
        key,
        stage.system.element({ scene, element }).grid.cells,
      );
    }
  }
  const reelGrids = new Map<
    string,
    {
      readonly cells: readonly (readonly Box[])[];
      readonly listed: boolean;
      readonly symbols: ReadonlySet<string>;
    }
  >();
  for (const [scene, element] of parts.reelsCellsByScene) {
    const grid = stage.system.element({ scene, element }).grid;
    reelGrids.set(`${scene}.${element}`, {
      cells: grid.cells,
      listed: grid.symbols.size > 0,
      symbols: grid.symbols,
    });
  }

  let skippedWhilePresenting = false;
  if (prelude) {
    // Where the portrait rows have another height, a strip keeps how far it went, as
    // in the symbols module. An early skip adds nothing to that, so the reference first
    // plays a loss out. Its strips then go as far as those of the round after a win.
    const stripsKeepPlace = [...parts.reelsCellsByScene].some(
      ([scene, element]) => {
        const area = stage.system.element({ scene, element });
        return area.layoutGrids?.some(
          (grid) => grid.opening.height !== area.grid.opening.height,
        );
      },
    );
    if (prelude.mode === "early-loss" && stripsKeepPlace) {
      queue.unshift(prelude.round);
      await spinAndStart();
      await stepUntil(500, () => read("lifecycle") === "idle");
    }
    const idx = (k: string) =>
      prelude.round.events.findIndex((e) => e.payload.kind === k);
    const preWinEval = idx("win-rules-evaluated");
    const preTarget =
      idx("award-applied") >= 0 ? idx("award-applied") : preWinEval;
    await spinAndStart();
    const waitTo =
      prelude.mode === "early-loss" ? idx("grid-revealed") : preWinEval;
    await stepUntil(
      300,
      () =>
        read("lifecycle") !== "presenting" ||
        (read("round.cursor") as number) >= waitTo,
    );
    if (prelude.mode !== "early-loss") {
      const boxesAt = clock.system.now();
      const clipsAt = stage.playedClips.length;
      await stepUntil(500, () => {
        if (read("lifecycle") !== "presenting") return true;
        if (prelude.mode === "mid-boxes")
          return clock.system.now() - boxesAt >= 300;
        const snap = stage.snapshot();
        const onPage = page !== undefined && page().amount !== money(0);
        const inScene = [...parts.winReadoutElements].some((k) =>
          elementAt(snap, k)?.attached.some(
            (a) => "text" in a && a.text !== "",
          ),
        );
        return (
          (read("round.cursor") as number) >= preTarget &&
          (game.stage.some((id) => stage.lifted(id).length > 0) ||
            stage.playedClips.length > clipsAt ||
            onPage ||
            inScene)
        );
      });
    }
    skippedWhilePresenting = read("lifecycle") === "presenting";
    if (skippedWhilePresenting) pressSpin(input, parts);
    await stepUntil(500, () => read("lifecycle") === "idle");
  }

  const winMinor = toMinorUnits(round.total, defaultBet, round.wager) ?? "0";
  const fmt = { currency: session.currency, language: session.language };
  const baseBalance = runningBalance - BigInt(defaultBet);
  const bal = (delta: bigint) => formatMoney(String(baseBalance + delta), fmt);

  // Set markers and roundStartMs BEFORE pressing spin so nothing at spin or last-reel-stop is missed.
  const roundStartMs = clock.system.now();
  let lastClip = stage.playedClips.length;
  let lastSound = audio.started().length;
  if (answer?.refused) {
    // No round comes, so all there is to see is looked at from the press on.
    const snapshots: StageSnapshot[] = [];
    pressSpin(input, parts);
    for (let elapsed = 0; elapsed <= 5_000; elapsed += 16) {
      await settleMicrotasks(24);
      snapshots.push(stage.snapshot());
      clock.advance(16);
    }
    return {
      refused: {
        clips: stage.playedClips.slice(lastClip).map(({ clip }) => clip),
        sounds: audio.started().slice(lastSound),
        last: snapshots.at(-1)!,
        before: snapshots.at(-2)!,
        lifted: game.stage.flatMap((id) => stage.lifted(id)),
        page: page?.(),
        lifecycle: read("lifecycle"),
        shownBalance: read("shown.balance"),
        balance: String(runningBalance),
        failures,
      },
    };
  }
  await spinAndStart();

  const winEvalIndex = round.events.findIndex(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const clipOf = (play: StageMotionPlay) =>
    canonicalJson({ ...play, start: play.start - roundStartMs });
  const makeStep = (phase: "spin" | "win", atMs: number) => {
    const step = {
      phase,
      atMs,
      cursor: read("round.cursor") as number,
      lifecycle: read("lifecycle"),
      snapshot: stage.snapshot(),
      clips: stage.playedClips.slice(lastClip).map(clipOf),
      sounds: audio.started().slice(lastSound),
      playingSounds: [...audio.playing()],
      page: page?.(),
    };
    lastClip = stage.playedClips.length;
    lastSound = audio.started().length;
    return step;
  };
  const spinSteps: ReturnType<typeof makeStep>[] = [];
  const winSteps: ReturnType<typeof makeStep>[] = [];

  for (let i = 0; i < 500; i++) {
    await settleMicrotasks(24);
    if ((read("round.cursor") as number) >= winEvalIndex) break;
    spinSteps.push(makeStep("spin", i * 16));
    clock.advance(16);
  }

  const restStart = clock.system.now();
  let idleAtMs: number | undefined;
  for (let elapsed = 0; elapsed <= 30_000; elapsed += 16) {
    await settleMicrotasks(24);
    const atMs = clock.system.now() - restStart;
    const step = makeStep("win", atMs);
    winSteps.push(step);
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

  const result = {
    restSnapshot,
    spinSteps,
    winSteps,
    failures,
    idleAtMs,
    lifecycle: read("lifecycle"),
    bet: defaultBet,
    baseBalance,
    fmt,
    expectedWin: winMinor,
    settledWin: read("settled.win"),
    shownWin: read("shown.win"),
    settledBalance: read("settled.balance"),
    shownBalance: read("shown.balance"),
    prePayBalance: bal(0n),
    postPayBalance: bal(BigInt(winMinor)),
    formattedWin: parts.readsPage
      ? money(Number(winMinor))
      : winMinor === "0"
        ? ""
        : formatMoney(winMinor, fmt),
    highlightGrids,
    reelGrids,
    skippedWhilePresenting,
  };

  // The next round, whose answer is here while the amount of this one still leaves.
  let changedOnLeaving: string | undefined;
  const stood = page?.();
  if (stood && stood.amount !== money(0)) {
    pressSpin(input, parts);
    for (let i = 0; i < 100; i++) {
      await settleMicrotasks(24);
      const left = page!();
      if (left.amount === money(0)) break;
      if (left.word !== stood.word) {
        changedOnLeaving = `The word beside ${left.amount} turned from "${stood.word}" to "${left.word}" as the amount left for the next round.`;
      }
      clock.advance(16);
    }
  }

  return { ...result, changedOnLeaving, refused: undefined };
}

type Run = Awaited<ReturnType<typeof runSingleRound>>;
type RunResult = Extract<Run, { readonly refused: undefined }>;
type Refused = NonNullable<Run["refused"]>;
type RecordedStep = RunResult["winSteps"][number];

interface RepCase {
  readonly label: string;
  readonly round: RecordedRound;
  readonly isLoss: boolean;
  readonly prelude?: Prelude;
  readonly quietUntilCursor?: number;
  readonly answerMs?: number;
}

interface EvalWave {
  readonly evalIdx: number;
  readonly accepted: readonly {
    readonly positions: readonly (readonly [number, number])[];
  }[];
  readonly cells: ReadonlyMap<string, readonly [number, number]>;
  readonly firstAwardIdx: number | undefined;
  readonly lastAwardIdx: number | undefined;
  readonly fallIdx: number | undefined;
  readonly prevTotalMinor: string;
  readonly afterTotalMinor: string;
}

const hasFall = (round: RecordedRound) =>
  round.events.some(
    (e) =>
      e.payload.kind === "grid-transformed" &&
      e.payload.operation === "cascade",
  );

function buildWaves(round: RecordedRound, bet: string): EvalWave[] {
  const waves: EvalWave[] = [];
  for (let i = 0; i < round.events.length; i += 1) {
    const event = round.events[i]!;
    if (event.payload.kind !== "win-rules-evaluated") continue;
    const accepted = event.payload.candidates.filter(
      (c) => c.disposition === "accepted",
    );
    const cells = new Map<string, readonly [number, number]>();
    for (const c of accepted) {
      for (const [reel, row] of c.positions) {
        cells.set(`${reel},${row}`, [reel, row]);
      }
    }
    let firstAwardIdx: number | undefined;
    let lastAwardIdx: number | undefined;
    let fallIdx: number | undefined;
    for (let j = i + 1; j < round.events.length; j += 1) {
      const kind = round.events[j]!.payload.kind;
      if (kind === "win-rules-evaluated" || kind === "round-completed") break;
      if (kind === "award-applied") {
        firstAwardIdx ??= j;
        lastAwardIdx = j;
      } else if (kind === "grid-transformed") {
        fallIdx = j;
        break;
      }
    }
    const prevRaw = event.runningTotal;
    const afterRaw =
      lastAwardIdx !== undefined
        ? round.events[lastAwardIdx]!.runningTotal
        : prevRaw;
    waves.push({
      evalIdx: i,
      accepted,
      cells,
      firstAwardIdx,
      lastAwardIdx,
      fallIdx,
      prevTotalMinor: toMinorUnits(prevRaw, bet, round.wager) ?? "0",
      afterTotalMinor: toMinorUnits(afterRaw, bet, round.wager) ?? "0",
    });
  }
  return waves;
}

function gridAtCursor(
  round: RecordedRound,
  cursor: number,
): readonly (readonly (string | null)[])[] {
  let grid: readonly (readonly (string | null)[])[] = [];
  for (let i = 0; i < round.events.length && i <= cursor; i += 1) {
    const payload = round.events[i]!.payload;
    if (payload.kind === "grid-revealed") grid = payload.columns;
    else if (payload.kind === "grid-transformed") grid = payload.after;
  }
  return grid;
}

/**
 * The grid before the fall that is on screen at this cursor. Until it is over, a cell
 * shows what it held or what it gets.
 */
function fallingFrom(round: RecordedRound, cursor: number) {
  const payload = round.events[cursor]?.payload;
  return payload?.kind === "grid-transformed" && payload.operation === "cascade"
    ? payload.before
    : undefined;
}

/** Reports every cell of a reel that is faint or away from its place. */
function checkCellsAtRest(
  fail: (message: string) => void,
  snapshot: StageSnapshot,
) {
  for (const scene of Object.values(snapshot.scenes)) {
    for (const element of Object.values(scene.elements)) {
      for (const [reel, { cells, attached }] of element.reels.entries()) {
        // Under a tall picture that stands, the reel's own cells are faded on purpose.
        if (attached.some((one) => "tall" in one && one.state)) continue;
        for (const { row, opacity, down } of cells ?? []) {
          if (opacity !== 1) {
            fail(`Reel ${reel} row ${row} is left faint where no fall is.`);
          }
          if (down !== 0) {
            fail(`Reel ${reel} row ${row} is left moved where no fall is.`);
          }
        }
      }
    }
  }
}

function compareCase(
  { label, round, isLoss, prelude, quietUntilCursor = Infinity }: RepCase,
  quiet: RunResult,
  loss: RunResult,
  parts: ResolvedParts,
  scenes: Readonly<Record<string, Scene>>,
): string[] {
  const issues = new Set<string>();
  const fail = (msg: string) => issues.add(`[${label}] ${msg}`);
  for (const [tag, run] of [
    ["Quiet", quiet],
    ["Losing", loss],
  ] as const) {
    if (run.changedOnLeaving) fail(run.changedOnLeaving);
    if (run.failures.length > 0) {
      fail(`${tag} round failed: ${run.failures.map(String).join("; ")}`);
    }
    if (run.lifecycle !== "idle" || run.idleAtMs === undefined) {
      fail(`${tag} round never finished (${JSON.stringify(run.lifecycle)}).`);
    }
  }
  if (quiet.idleAtMs === undefined || loss.idleAtMs === undefined) {
    return [...issues];
  }

  if (
    quiet.settledWin !== quiet.expectedWin ||
    quiet.shownWin !== quiet.expectedWin
  ) {
    fail(
      `Expected win ${quiet.expectedWin}, got ${JSON.stringify(quiet.settledWin)}/${JSON.stringify(quiet.shownWin)}.`,
    );
  }
  if (quiet.shownBalance !== quiet.settledBalance) {
    fail(
      `Balance mismatch: ${JSON.stringify(quiet.shownBalance)} vs ${JSON.stringify(quiet.settledBalance)}.`,
    );
  }

  const isPartialQuiet = Number.isFinite(quietUntilCursor);
  const hasCascade = hasFall(round);
  const preludeHasCascade = prelude !== undefined && hasFall(prelude.round);
  const waves = buildWaves(round, quiet.bet);
  const quietWaves = waves.filter((w) => w.evalIdx < quietUntilCursor);
  const winningQuietWaves = quietWaves.filter((w) => w.accepted.length > 0);
  const formatWin = (minor: string) =>
    parts.readsPage
      ? money(Number(minor))
      : minor === "0"
        ? ""
        : formatMoney(minor, quiet.fmt);
  const formatBal = (minor: string) =>
    formatMoney(String(quiet.baseBalance + BigInt(minor)), quiet.fmt);

  // Only a game that asks for it, on every highlight, shows no box. One without any does not.
  const amountOnly =
    parts.amountElements.size > 0 &&
    parts.amountElements.size === parts.highlightElements.size;

  // A game that shows the amount alone has nothing to wait for.
  if (
    !isLoss &&
    !hasCascade &&
    !isPartialQuiet &&
    amountOnly &&
    quiet.idleAtMs > loss.idleAtMs + 16
  ) {
    fail(
      `Quiet duration ${quiet.idleAtMs} ms, longer than a loss (${loss.idleAtMs} ms), though the game shows the amount alone.`,
    );
  }

  // Plan-fixed timing: 1 line -> 600 ms (±1 frame); several -> (600..1,200 ms + 1 frame).
  if (
    !isLoss &&
    !hasCascade &&
    !isPartialQuiet &&
    !amountOnly &&
    parts.highlightElements.size > 0
  ) {
    const multiLine = (waves[0]?.accepted.length ?? 0) > 1;
    if (!multiLine && (quiet.idleAtMs < 584 || quiet.idleAtMs > 616)) {
      fail(
        `Single-line quiet duration ${quiet.idleAtMs} ms outside 600 ms (±1 frame).`,
      );
    } else if (multiLine && (quiet.idleAtMs <= 600 || quiet.idleAtMs > 1216)) {
      fail(
        `Multi-line quiet duration ${quiet.idleAtMs} ms outside (600..1,200 ms + 1 frame).`,
      );
    }
  }

  const expectedBoxesFor = (wave: EvalWave | undefined) => {
    const map = new Map<string, { cellKey: string; cell: Box }[]>();
    for (const key of parts.highlightElements) {
      const grid = quiet.highlightGrids.get(key);
      const list: { cellKey: string; cell: Box }[] = [];
      if (wave && !parts.amountElements.has(key)) {
        for (const [cellKey, [reel, row]] of wave.cells) {
          const cell = grid?.[reel]?.[row];
          if (cell) list.push({ cellKey, cell });
        }
      }
      map.set(key, list);
    }
    return map;
  };

  const lossButtons = new Map<string, Set<number>>();
  for (const step of [...loss.spinSteps, ...loss.winSteps]) {
    for (const key of parts.buttonElements) {
      const el = elementAt(step.snapshot, key);
      if (!el) continue;
      let set = lossButtons.get(key);
      if (!set) lossButtons.set(key, (set = new Set()));
      set.add(el.pose.opacity);
    }
  }

  const waveForCursor = (cursor: number): number => {
    let found = -1;
    for (let i = 0; i < quietWaves.length; i += 1) {
      if (cursor >= quietWaves[i]!.evalIdx) found = i;
      else break;
    }
    return found;
  };

  const boxColors = new Map<string, string>();
  const boxTracks = new Map<string, Map<string, BoxTrack>>();
  const waveDrawnCells = new Map<number, Set<string>>();
  const waveStartMs = new Map<number, number>();
  const waveEndMs = new Map<number, number>();
  let currentWaveIdx = -1;
  let sawWinAmount = false;

  const finalizeWave = (waveIdx: number) => {
    const wave = quietWaves[waveIdx];
    if (!wave || wave.accepted.length === 0 || amountOnly) return;
    const drawn = waveDrawnCells.get(waveIdx) ?? new Set<string>();
    if (drawn.size === 0) {
      fail(`No plain win box was shown for evaluation ${waveIdx}.`);
    } else {
      for (const cellKey of wave.cells.keys()) {
        if (!drawn.has(cellKey)) {
          fail(
            `Missing plain box for winning cell ${cellKey} in evaluation ${waveIdx}.`,
          );
        }
      }
    }
    if (wave.accepted.length === 1) {
      for (const [key, tracks] of boxTracks) {
        for (const [cellKey, track] of tracks) {
          if (!track.reachedFull) {
            fail(
              `Single-line box ${key}:${cellKey} never reached full opacity in evaluation ${waveIdx}.`,
            );
          }
        }
      }
    }
    const start = waveStartMs.get(waveIdx);
    const end = waveEndMs.get(waveIdx);
    if (
      hasCascade &&
      parts.highlightElements.size > 0 &&
      start !== undefined &&
      end !== undefined
    ) {
      const duration = end - start;
      const multi = wave.accepted.length > 1;
      if (!multi && (duration < 584 || duration > 616)) {
        fail(
          `Single-line quiet evaluation ${waveIdx} duration ${duration} ms outside 600 ms (±1 frame).`,
        );
      } else if (multi && (duration <= 600 || duration > 1216)) {
        fail(
          `Multi-line quiet evaluation ${waveIdx} duration ${duration} ms outside (600..1,200 ms + 1 frame).`,
        );
      }
    }
  };

  const checkBoxOpacity = (
    track: BoxTrack,
    op: number,
    atMs: number,
    isIdle: boolean,
  ): string | undefined => {
    const eps = 1e-6;
    if (op < -eps || op > 1 + eps) return `box opacity ${op} outside [0, 1]`;
    const prev = track.lastOpacity;
    const delta = op - prev;
    track.lastOpacity = op;
    if (op >= 1 - eps) track.reachedFull = true;
    if (isIdle) {
      track.phase = "leaving";
      return delta > eps
        ? `box rose while leaving (${prev} -> ${op})`
        : undefined;
    }
    if (op <= eps) return `box was not visible before leaving (opacity=${op})`;

    const pulse = (where: string) => `box pulsed ${where} (${prev} -> ${op})`;
    if (track.phase === "rising") {
      if (delta < -eps) return pulse("while rising");
      if (op >= 1 - eps) track.phase = "standing";
      else if (atMs - track.firstAtMs > 160) {
        return `box did not reach full opacity within 160 ms (opacity=${op})`;
      }
      return undefined;
    }
    return Math.abs(op - 1) > eps || Math.abs(delta) > eps
      ? pulse("while standing")
      : undefined;
  };

  const checkHighlight = (
    key: string,
    q: RecordedStep,
    qAtt: readonly Attached[],
    lAtt: readonly Attached[],
    waveIdx: number,
  ) => {
    const nonDraw = (list: readonly Attached[]) =>
      list.filter((a) => !("shapes" in a));
    if (!sameValue(nonDraw(qAtt), nonDraw(lAtt))) {
      fail(`Attachment changed on ${key}`);
    }
    const qShapes = qAtt.flatMap((a) => ("shapes" in a ? a.shapes : []));
    const lShapes = lAtt.flatMap((a) => ("shapes" in a ? a.shapes : []));
    if (isLoss || q.phase === "spin") {
      if (!sameValue(qShapes, lShapes)) fail(`Unexpected box shape on ${key}`);
      return;
    }

    if (parts.amountElements.has(key)) {
      if (!sameValue(qShapes, lShapes)) {
        fail(
          `A box or another mark on ${key} at ${q.atMs} ms, though wins.quiet "amount" shows the amount alone`,
        );
      }
      return;
    }

    const wave = waveIdx >= 0 ? quietWaves[waveIdx] : undefined;
    // In a fall the plain boxes of the count before it leave, as at the end of a round.
    const inFall = wave?.fallIdx !== undefined && q.cursor >= wave.fallIdx;
    const expected = expectedBoxesFor(wave).get(key) ?? [];

    // Take valid plain boxes out of qShapes first; the remaining drawing list must equal lShapes in order.
    const seen = new Set<string>();
    const boxes: { cellKey: string; color: string; opacity: number }[] = [];
    const restQ: Shape[] = [];
    const restFaults: string[] = [];
    for (const shape of qShapes) {
      const res = plainBoxFault(shape, expected);
      if ("fault" in res) {
        restQ.push(shape);
        restFaults.push(res.fault);
      } else if (seen.has(res.cellKey)) {
        fail(`Duplicate box on cell ${res.cellKey} of ${key}`);
      } else {
        seen.add(res.cellKey);
        let drawnSet = waveDrawnCells.get(waveIdx);
        if (!drawnSet) {
          drawnSet = new Set<string>();
          waveDrawnCells.set(waveIdx, drawnSet);
        }
        drawnSet.add(res.cellKey);
        boxes.push(res);
      }
    }
    if (!sameValue(restQ, lShapes)) {
      if (lShapes.length === 0) {
        for (const f of restFaults) fail(`Non-plain box on ${key}: ${f}`);
      }
      fail(`Highlight drawings list differed on ${key}`);
    }

    let tracks = boxTracks.get(key);
    if (!tracks) boxTracks.set(key, (tracks = new Map<string, BoxTrack>()));
    for (const box of boxes) {
      const known = boxColors.get(key);
      if (known === undefined) boxColors.set(key, box.color);
      else if (box.color !== known) {
        fail(`Box color changed on ${key}: ${known} -> ${box.color}`);
      }
      let track = tracks.get(box.cellKey);
      if (!track) {
        track = {
          firstAtMs: q.atMs,
          lastOpacity: box.opacity,
          phase: q.lifecycle === "idle" || inFall ? "leaving" : "rising",
          reachedFull: false,
          left: false,
        };
        tracks.set(box.cellKey, track);
      } else if (track.left) {
        fail(`Box for cell ${box.cellKey} reappeared after leaving on ${key}`);
        continue;
      }
      const fault = checkBoxOpacity(
        track,
        box.opacity,
        q.atMs,
        q.lifecycle === "idle" || inFall,
      );
      if (fault) fail(`${fault} on ${key}`);
    }
    for (const [cellKey, track] of tracks) {
      if (seen.has(cellKey)) continue;
      if (q.lifecycle === "idle" || inFall) {
        track.left = true;
      } else {
        fail(
          `Box ${cellKey} disappeared before leaving on ${key} at ${q.atMs} ms`,
        );
      }
    }
  };

  /** Where a step of the winning run stands to the award of its evaluation. */
  const awardTime = (step: RecordedStep, wave: EvalWave | undefined) => {
    if (
      step.lifecycle === "idle" ||
      wave?.firstAwardIdx === undefined ||
      wave.lastAwardIdx === undefined
    ) {
      return "after";
    }
    if (step.cursor < wave.firstAwardIdx) return "before";
    return step.cursor <= wave.lastAwardIdx ? "during" : "after";
  };

  /** The word that the page showed last beside an amount, of each run. */
  const words = new Map<string, string>();

  /** The rules of a win readout, for what the page shows, and the word beside it. */
  const checkPageResult = (
    q: RecordedStep,
    l: RecordedStep,
    waveIdx: number,
  ) => {
    const wave = waveIdx >= 0 ? quietWaves[waveIdx] : undefined;
    for (const [side, step] of [
      ["quiet", q],
      ["loss", l],
    ] as const) {
      if (!step.page) continue;
      const { amount, word, counting } = step.page;
      const quietly = side === "loss" || isLoss || step.phase === "spin";
      const prevWin = formatWin(quietly ? "0" : (wave?.prevTotalMinor ?? "0"));
      const afterWin = formatWin(
        quietly ? "0" : (wave?.afterTotalMinor ?? "0"),
      );
      const when = quietly ? "after" : awardTime(step, wave);
      const allowed =
        when === "before"
          ? [prevWin]
          : when === "during"
            ? [prevWin, afterWin]
            : [afterWin];
      if (!allowed.includes(amount)) {
        fail(
          `Unexpected win amount "${amount}" on the page (expected "${allowed.join('" or "')}", ${side}, cursor=${step.cursor})`,
        );
      } else if (!quietly && step.lifecycle === "idle") {
        sawWinAmount ||= amount === quiet.formattedWin;
      }
      // An amount up to the bet is a "Win" only while it counts to one above the
      // bet, and never once it has been "Returned".
      const shown = parseDisplayedMinor(amount) ?? 0n;
      const bet = BigInt(quiet.bet);
      const upToBet = shown > 0n && shown <= bet;
      const toAboveBet = BigInt(wave?.afterTotalMinor ?? "0") > bet;
      const expectedWord = !upToBet
        ? "Win"
        : counting && toAboveBet
          ? (words.get(side) ?? "Win")
          : "Returned";
      if (shown > 0n) words.set(side, word);
      else words.delete(side);
      if (word !== expectedWord) {
        fail(
          `The page shows "${word}" beside ${amount} (expected "${expectedWord}", ${side}, cursor=${step.cursor})`,
        );
      }
    }
  };

  const checkReadout = (
    key: string,
    kind: "win" | "balance",
    q: RecordedStep,
    l: RecordedStep,
    qAtt: readonly Attached[],
    lAtt: readonly Attached[],
    restAtt: readonly Attached[],
    waveIdx: number,
  ) => {
    const wave = waveIdx >= 0 ? quietWaves[waveIdx] : undefined;
    for (const [side, step, run, att] of [
      ["quiet", q, quiet, qAtt],
      ["loss", l, loss, lAtt],
    ] as const) {
      if (att.length !== restAtt.length) {
        fail(
          `Attachment count in ${side} on ${key} (${att.length} vs ${restAtt.length})`,
        );
        continue;
      }
      for (let i = 0; i < att.length; i++) {
        const item = att[i]!;
        const rItem = restAtt[i]!;
        if (!("text" in item) || !("text" in rItem)) {
          if (side === "quiet" && !sameValue(item, lAtt[i])) {
            fail(`Non-text attachment changed on ${key}`);
          }
          continue;
        }
        const { text, look, scale = 1 } = item;
        if (scale !== (rItem.scale ?? 1) || scale !== 1) {
          fail(`${kind} readout scale in ${side} on ${key} was ${scale}`);
        }
        if (!sameValue(look, rItem.look)) {
          fail(`${kind} readout look changed in ${side} on ${key}`);
        }
        if (side === "loss" || isLoss || step.phase === "spin") {
          if (kind === "balance") {
            const atIdle = step.lifecycle === "idle" && step.phase === "win";
            const ok = atIdle
              ? text === run.postPayBalance
              : text === run.prePayBalance || text === run.postPayBalance;
            if (!ok) fail(`Unexpected balance "${text}" (${side}) on ${key}`);
          } else if (text !== "") {
            fail(`Unexpected win text "${text}" (${side}) on ${key}`);
          }
          continue;
        }

        // Strict per-evaluation win and balance expectations for the quiet run.
        const prevMinor = wave ? wave.prevTotalMinor : "0";
        const afterMinor = wave ? wave.afterTotalMinor : "0";
        const prevWin = formatWin(prevMinor);
        const afterWin = formatWin(afterMinor);
        const prevBal = formatBal(prevMinor);
        const afterBal = formatBal(afterMinor);
        const when = awardTime(step, wave);
        const beforeAward = when === "before";
        const duringAward = when === "during";

        if (kind === "balance") {
          const ok = beforeAward
            ? text === prevBal
            : duringAward
              ? text === prevBal || text === afterBal
              : text === afterBal;
          if (!ok) {
            fail(
              `Unexpected balance "${text}" (quiet, cursor=${step.cursor}) on ${key}`,
            );
          }
        } else if (beforeAward) {
          if (text !== prevWin) {
            fail(
              `Win amount "${text}" before boxes finished (expected "${prevWin}", ${step.atMs}/${quiet.idleAtMs} ms) on ${key}`,
            );
          }
        } else if (duringAward) {
          if (text !== prevWin && text !== afterWin) {
            fail(
              `Unexpected win amount "${text}" during award (expected "${prevWin}" or "${afterWin}") on ${key}`,
            );
          }
        } else if (text !== afterWin) {
          fail(
            `Unexpected win amount "${text}" (expected "${afterWin}", cursor=${step.cursor}) on ${key}`,
          );
        } else if (step.lifecycle === "idle" && text === quiet.formattedWin) {
          sawWinAmount = true;
        }
      }
    }
  };

  const checkReels = (
    key: string,
    q: RecordedStep,
    l: RecordedStep,
    qRest: Omit<ElementSnapshot, "pose" | "attached">,
    lRest: Omit<ElementSnapshot, "pose" | "attached">,
    clips: Scene["clips"],
  ) => {
    const { reels: qReels, ...qElRest } = qRest;
    const { reels: lReels, ...lElRest } = lRest;
    // Neither run has won anything here. Alike in both, a dimmed symbol would differ nowhere.
    if (
      q.phase === "win" &&
      (dimsOrEnlarges(qElRest.symbolWin) || dimsOrEnlarges(lElRest.symbolWin))
    ) {
      fail(
        `A symbol was dimmed or enlarged on ${key} with nothing to celebrate`,
      );
    }
    if (!sameValue(qElRest, lElRest)) {
      fail(`Element or reel state changed: ${key}`);
    }
    if (qReels.length !== lReels.length) {
      fail(
        `Reel count changed on ${key}: ${qReels.length} vs ${lReels.length}`,
      );
      return;
    }
    const reelInfo = quiet.reelGrids.get(key);
    const expectedGrid =
      q.phase === "win" ? gridAtCursor(round, q.cursor) : undefined;
    for (let col = 0; col < qReels.length; col += 1) {
      const qReel = qReels[col]!;
      const lReel = lReels[col]!;
      // Where a cell is faint or moved is judged on its own, against the falls.
      const { attached: qAll, ...qReelRest } = { ...qReel, cells: undefined };
      const { attached: lAll, ...lReelRest } = { ...lReel, cells: undefined };
      // The shorter run has ended and its last step stands in, so the loops of the
      // other have gone on.
      const compared = (all: typeof qAll) =>
        q.atMs === l.atMs ? all : all.map((one) => withoutLoopTime(one, clips));
      const qReelAtt = compared(qAll);
      const lReelAtt = compared(lAll);
      if (!sameValue(qReelRest, lReelRest)) {
        fail(`Reel ${col} state changed: ${key}`);
      }
      if (qReelAtt.length !== lReelAtt.length) {
        fail(`Reel ${col} attachment count changed: ${key}`);
        continue;
      }
      if (!hasCascade && !(preludeHasCascade && q.phase === "spin")) {
        if (!sameValue(qReelAtt, lReelAtt)) {
          fail(`Element or reel state changed: ${key}`);
        }
        continue;
      }
      const colBoxes = reelInfo?.cells[col];
      const colExpected = expectedGrid?.[col];
      const colBefore =
        q.phase === "win" ? fallingFrom(round, q.cursor)?.[col] : undefined;
      const rowForCenter = (center: {
        readonly x: number;
        readonly y: number;
      }) => {
        if (!colBoxes) return -1;
        return colBoxes.findIndex(
          (cell) =>
            near(center.x, cell.x + cell.width / 2) &&
            near(center.y, cell.y + cell.height / 2),
        );
      };

      if (q.phase === "spin" && preludeHasCascade) {
        for (let j = 0; j < qReelAtt.length; j += 1) {
          const qa = qReelAtt[j]!;
          const la = lReelAtt[j]!;
          if ("symbol" in qa && "symbol" in la) {
            if (!sameValue(qa.center, la.center)) {
              fail(`Reel ${col} symbol center changed during spin: ${key}`);
            } else if (
              qa.symbol !== undefined &&
              reelInfo &&
              reelInfo.listed &&
              !reelInfo.symbols.has(qa.symbol)
            ) {
              fail(
                `Reel ${col} showed unknown symbol "${qa.symbol}" during spin: ${key}`,
              );
            }
          } else if (!sameValue(qa, la)) {
            fail(
              `Reel ${col} non-symbol attachment changed during spin: ${key}`,
            );
          }
        }
        continue;
      }

      // Win phase of a cascading round: check every visible cell against the recorded grid of this step,
      // and every other attachment strictly against the losing round.
      const matchedRows = new Set<number>();
      for (let j = 0; j < qReelAtt.length; j += 1) {
        const qa = qReelAtt[j]!;
        const la = lReelAtt[j]!;
        if ("symbol" in qa && "symbol" in la) {
          if (!sameValue(qa.center, la.center)) {
            fail(`Reel ${col} symbol center changed: ${key}`);
            continue;
          }
          const row = rowForCenter(qa.center);
          if (row >= 0 && colExpected && reelInfo?.listed) {
            matchedRows.add(row);
            const expectedSymbol = colExpected[row] ?? undefined;
            if (
              qa.symbol !== expectedSymbol &&
              qa.symbol !== (colBefore?.[row] ?? expectedSymbol)
            ) {
              fail(
                `Reel ${col} row ${row} showed ${JSON.stringify(qa.symbol)} instead of recorded ${JSON.stringify(expectedSymbol)} at cursor ${q.cursor}: ${key}`,
              );
            }
          } else if (!sameValue(qa, la)) {
            fail(`Reel ${col} padding symbol changed: ${key}`);
          }
        } else if (
          !reelInfo?.listed &&
          colExpected &&
          j >= 1 &&
          "symbol" in qReelAtt[j - 1]! &&
          "text" in qa &&
          "text" in la
        ) {
          const symNode = qReelAtt[j - 1] as {
            readonly center: { readonly x: number; readonly y: number };
            readonly symbol: string | undefined;
          };
          const row = rowForCenter(symNode.center);
          if (row >= 0) {
            matchedRows.add(row);
            const expectedText = colExpected[row] ?? "";
            if (
              qa.text !== expectedText ||
              !sameValue(qa.look, la.look) ||
              qa.scale !== la.scale ||
              qa.opacity !== la.opacity
            ) {
              fail(
                `Reel ${col} row ${row} text differed from recorded ${JSON.stringify(expectedText)} at cursor ${q.cursor}: ${key}`,
              );
            }
          } else if (!sameValue(qa, la)) {
            fail(`Reel ${col} non-grid text changed: ${key}`);
          }
        } else if (!sameValue(qa, la)) {
          if (reelInfo?.listed) {
            fail(`Reel ${col} attachment changed: ${key}`);
          }
        }
      }
      if (colExpected && colBoxes && matchedRows.size !== colExpected.length) {
        fail(
          `Reel ${col} matched ${matchedRows.size} of ${colExpected.length} recorded rows at cursor ${q.cursor}: ${key}`,
        );
      }
    }
  };

  const checkElement = (
    sceneId: string,
    elId: string,
    q: RecordedStep,
    l: RecordedStep,
    qEl: ElementSnapshot,
    lEl: ElementSnapshot,
    waveIdx: number,
  ) => {
    const key = `${sceneId}.${elId}`;
    const rEl = quiet.restSnapshot.scenes[sceneId]?.elements[elId];
    const { pose: qPose, attached: qAtt, ...qRest } = qEl;
    const { pose: lPose, attached: lAtt, ...lRest } = lEl;
    if (parts.reelsCellsByScene.get(sceneId) === elId) {
      checkReels(key, q, l, qRest, lRest, scenes[sceneId]?.clips);
    } else if (!sameValue(qRest, lRest)) {
      fail(`Element or reel state changed: ${key}`);
    }
    if (parts.buttonElements.has(key)) {
      const { opacity: qOp, ...qPoseRest } = qPose;
      const { opacity: lOp, ...lPoseRest } = lPose;
      const allowed = lossButtons.get(key)?.has(qOp) ?? false;
      const idleDiff =
        q.lifecycle === "idle" && l.lifecycle === "idle" && qOp !== lOp;
      if (!sameValue(qPoseRest, lPoseRest) || !allowed || idleDiff) {
        fail(`Piece changed: ${key}`);
      }
    } else if (!sameValue(qPose, lPose)) {
      fail(`Piece changed: ${key}`);
    }

    if (parts.highlightElements.has(key)) {
      checkHighlight(key, q, qAtt, lAtt, waveIdx);
    } else if (parts.winReadoutElements.has(key) && rEl) {
      checkReadout(key, "win", q, l, qAtt, lAtt, rEl.attached, waveIdx);
    } else if (parts.balanceReadoutElements.has(key) && rEl) {
      checkReadout(key, "balance", q, l, qAtt, lAtt, rEl.attached, waveIdx);
    } else if (!sameValue(qAtt, lAtt)) {
      fail(`Attachment changed on ${key}`);
    }
  };

  const keysOf = (a: object, b: object) =>
    new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const [qSteps, lSteps] of [
    [quiet.spinSteps, loss.spinSteps],
    [quiet.winSteps, loss.winSteps],
  ] as const) {
    /** The stop sounds that a fall has started and that still play. */
    const fellWith = new Set<string>();
    for (let i = 0; i < Math.max(qSteps.length, lSteps.length); i++) {
      const q = qSteps[Math.min(i, qSteps.length - 1)];
      const l = lSteps[Math.min(i, lSteps.length - 1)];
      if (!q || !l) continue;
      if (q.phase === "win" && q.cursor >= quietUntilCursor) {
        if (currentWaveIdx >= 0) {
          if (!waveEndMs.has(currentWaveIdx)) {
            waveEndMs.set(currentWaveIdx, q.atMs);
          }
          finalizeWave(currentWaveIdx);
          currentWaveIdx = -1;
        }
        break;
      }
      let waveIdx = -1;
      if (q.phase === "win") {
        waveIdx = waveForCursor(q.cursor);
        if (
          currentWaveIdx >= 0 &&
          !waveEndMs.has(currentWaveIdx) &&
          q.cursor > quietWaves[currentWaveIdx]!.evalIdx
        ) {
          waveEndMs.set(currentWaveIdx, q.atMs);
        }
        if (waveIdx !== currentWaveIdx) {
          if (currentWaveIdx >= 0) {
            finalizeWave(currentWaveIdx);
            boxTracks.clear();
          }
          currentWaveIdx = waveIdx;
          if (waveIdx >= 0 && !waveStartMs.has(waveIdx)) {
            waveStartMs.set(waveIdx, q.atMs);
          }
        }
      }
      checkPageResult(q, l, waveIdx);
      reportDiff(fail, "Clip", q.clips, l.clips);
      // Symbols that fall stop as reels do, and sound like them. A loss has no fall. So a
      // stop sound may start while a fall is on screen, and play on until it is over.
      const falling =
        q.phase === "win" && fallingFrom(round, q.cursor) !== undefined;
      for (const id of fellWith) {
        if (!q.playingSounds.includes(id)) fellWith.delete(id);
      }
      const begun = falling
        ? q.sounds.filter((id) => parts.stopSounds.has(id))
        : [];
      for (const id of begun) fellWith.add(id);
      reportDiff(
        fail,
        "Sound",
        q.sounds.filter((id) => !begun.includes(id)),
        l.sounds,
      );
      reportDiff(
        fail,
        "Playing sound",
        q.playingSounds.filter((id) => !fellWith.has(id)),
        l.playingSounds,
      );
      // A cell is faint or away from its place only while a fall is on screen.
      for (const [step, fall] of [
        [q, falling],
        [l, false],
      ] as const) {
        if (!fall) checkCellsAtRest(fail, step.snapshot);
      }
      // Alike in both runs, a win's sound would differ nowhere.
      for (const step of [q, l]) {
        for (const id of [...step.sounds, ...step.playingSounds]) {
          if (parts.winSounds.has(id)) {
            fail(`The win sound "${id}" played with nothing to celebrate`);
          }
        }
      }
      const { playing: qPlay, scenes: qScenes, ...qRest } = q.snapshot;
      const { playing: lPlay, scenes: lScenes, ...lRest } = l.snapshot;
      if (!sameValue(qRest, lRest)) {
        fail(
          `Stage state differed: ${JSON.stringify(qRest)} vs ${JSON.stringify(lRest)}`,
        );
      }
      if (!sameValue(stripPlay(qPlay), stripPlay(lPlay))) {
        fail("Active clips differed");
      }
      for (const sceneId of keysOf(qScenes, lScenes)) {
        const qScene = qScenes[sceneId];
        const lScene = lScenes[sceneId];
        if (!qScene || !lScene) {
          fail(`Scene presence differed: ${sceneId}`);
          continue;
        }
        const { elements: qEls, lifted: qLift, ...qSRest } = qScene;
        const { elements: lEls, lifted: lLift, ...lSRest } = lScene;
        if (!sameValue(qSRest, lSRest)) {
          fail(
            `Scene state differed on ${sceneId}: ${JSON.stringify(qSRest)} vs ${JSON.stringify(lSRest)}`,
          );
        }
        if (!sameValue(qLift, lLift)) {
          const fmt = ({ column, row }: { column: number; row: number }) =>
            `${sceneId}@${column},${row}`;
          reportDiff(
            fail,
            "Lifted symbol",
            qLift.map(fmt),
            lLift.map(fmt),
            q.phase === "spin" ? " (lingered during spin)" : "",
          );
        }
        for (const elId of keysOf(qEls, lEls)) {
          const qEl = qEls[elId];
          const lEl = lEls[elId];
          if (!qEl || !lEl)
            fail(`Element presence differed: ${sceneId}.${elId}`);
          else checkElement(sceneId, elId, q, l, qEl, lEl, waveIdx);
        }
      }
    }
  }

  if (!isLoss) {
    if (currentWaveIdx >= 0) {
      finalizeWave(currentWaveIdx);
    }
    if (winningQuietWaves.length === 0) {
      fail("No winning evaluation was found to check.");
    }
    if (!isPartialQuiet) {
      if (!sawWinAmount)
        fail(`Win amount ${quiet.formattedWin} was never shown.`);
      const last = quiet.winSteps.at(-1);
      for (const key of parts.highlightElements) {
        const shapes = last && elementAt(last.snapshot, key)?.attached;
        if (shapes?.some((a) => "shapes" in a && a.shapes.length > 0)) {
          fail(`Box remained 2 s after idle on ${key}.`);
        }
      }
    }
  }
  return [...issues];
}

function winningStepCount(round: RecordedRound): number {
  let count = 0;
  for (const event of round.events) {
    if (
      event.payload.kind === "win-rules-evaluated" &&
      event.payload.candidates.some((c) => c.disposition === "accepted")
    ) {
      count += 1;
    }
  }
  return count;
}

function parseDisplayedMinor(text: string): bigint | undefined {
  if (text === "") return 0n;
  const digits = text.replace(/[^0-9]/g, "");
  return digits.length > 0 ? BigInt(digits) : undefined;
}

async function checkMonotonicAmounts(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  parts: ResolvedParts,
  libraries: readonly Library[],
  sources: readonly { readonly label: string; readonly round: RecordedRound }[],
): Promise<string[]> {
  if (
    sources.length === 0 ||
    (parts.winReadoutElements.size === 0 && !parts.readsPage)
  ) {
    return [];
  }
  const problems: string[] = [];
  const betLevels = betLevelsOf(game);
  const defaultBet = betLevels[0] ?? "100";
  const hasPortrait = Object.values(scenes).some(
    (scene) => scene.portrait !== undefined,
  );
  const layouts: readonly ("landscape" | "portrait")[] = hasPortrait
    ? ["landscape", "portrait"]
    : ["landscape"];

  for (const layout of layouts) {
    let nextRound: RecordedRound | undefined;
    const session = {
      sessionId: "a".repeat(32),
      balance: "100000",
      currency: "EUR",
      language: "en",
      rules: {
        betLevels,
        minimumSpinMs: 0,
        autoplay: false,
        quickStop: false,
        turbo: false,
      },
    };
    const fmt = { currency: session.currency, language: session.language };
    let runningBalance = BigInt(session.balance);
    const { engine, network, input, stage, clock, model, graph, read } =
      openHeadlessGame({
        game,
        scenes,
        libraries,
        reelsCellsByScene: parts.reelsCellsByScene,
        post: (path, message) => {
          if (path === "/api/session") {
            return Promise.resolve({
              ...session,
              balance: String(runningBalance),
            });
          }
          if (path === "/api/spin") {
            const req = message as { requestId: string; bet: string };
            const r = nextRound!;
            const win = toMinorUnits(r.total, req.bet, r.wager) ?? "0";
            runningBalance = runningBalance - BigInt(req.bet) + BigInt(win);
            return Promise.resolve({
              outcome: "settled",
              requestId: req.requestId,
              bet: req.bet,
              balance: String(runningBalance),
              round: r,
            });
          }
          return Promise.reject(new Error(`Unexpected ${path}`));
        },
      });

    if (layout === "portrait") stage.turn(true);
    network.start(engine);
    for (let i = 0; i < 100; i += 1) {
      await settleMicrotasks(12);
      if (read("lifecycle") === "idle") break;
      clock.advance(16);
    }

    const page = parts.readsPage
      ? pageReader(model, graph.scope.targets)
      : undefined;
    const readWinText = (): string => {
      if (page) return page().amount;
      const snap = stage.snapshot();
      for (const key of parts.winReadoutElements) {
        const el = elementAt(snap, key);
        const textAtt = el?.attached.find((a) => "text" in a);
        if (textAtt && "text" in textAtt) return textAtt.text;
      }
      return "";
    };

    for (const { label, round } of sources) {
      // Snap cleanly to idle with 0 win between rounds so no prior round's soft fade overlaps.
      engine.start({
        balance: String(runningBalance),
        currency: session.currency,
        language: session.language,
        rules: session.rules,
      });
      await settleMicrotasks(8);

      nextRound = round;
      const expectedMinor = BigInt(
        toMinorUnits(round.total, defaultBet, round.wager) ?? "0",
      );
      const expectedFormatted = parts.readsPage
        ? money(Number(expectedMinor))
        : expectedMinor === 0n
          ? ""
          : formatMoney(String(expectedMinor), fmt);
      const spinStart = clock.system.now();
      pressSpin(input, parts);
      for (let i = 0; i < 100; i += 1) {
        await settleMicrotasks(12);
        if (read("lifecycle") === "presenting") break;
        clock.advance(16);
      }

      let maxSeen = 0n;
      let maxSeenText = "";
      let dropped = false;
      for (let i = 0; i < 2000; i += 1) {
        await settleMicrotasks(12);
        const text = readWinText();
        const parsed = parseDisplayedMinor(text);
        if (parsed !== undefined) {
          if (parsed < maxSeen && !dropped) {
            dropped = true;
            problems.push(
              `${label} (${layout}): shown win amount dropped from ${maxSeenText || "(empty)"} to ${text || "(empty)"} at ${clock.system.now() - spinStart} ms.`,
            );
          } else if (parsed > maxSeen) {
            maxSeen = parsed;
            maxSeenText = text;
          }
        }
        if (read("lifecycle") === "idle") break;
        clock.advance(16);
      }
      await settleMicrotasks(12);
      const finalText = readWinText();
      if (finalText !== expectedFormatted) {
        problems.push(
          `${label} (${layout}): round ended showing ${finalText || "(empty)"}, expected ${expectedFormatted || "(empty)"}.`,
        );
      }
    }

    engine.stop();
    network.stop();
  }

  return problems;
}

/**
 * A spin that is refused wins nothing, so it may show and sound only what a losing
 * round does.
 */
function checkRefused(
  label: string,
  refused: Refused,
  loss: RunResult,
  parts: ResolvedParts,
): string[] {
  const problems: string[] = [];
  const fail = (msg: string) => problems.push(`[${label}] ${msg}`);
  const steps = [...loss.spinSteps, ...loss.winSteps];
  const sounds = new Set(steps.flatMap((step) => step.sounds));
  for (const sound of new Set(refused.sounds)) {
    if (!sounds.has(sound)) fail(`The sound ${sound} plays.`);
  }
  const clips = new Set(
    loss.winSteps
      .concat(loss.spinSteps)
      .flatMap((step) => step.clips)
      .map((clip) => (JSON.parse(clip) as { readonly clip: string }).clip),
  );
  for (const clip of new Set(refused.clips)) {
    if (!clips.has(clip)) fail(`The clip ${clip} plays.`);
  }
  const rest = steps.at(-1)!.snapshot;
  for (const key of parts.highlightElements) {
    const now = elementAt(refused.last, key);
    if (
      !sameValue(now?.attached, elementAt(rest, key)?.attached) ||
      dimsOrEnlarges(now?.symbolWin)
    ) {
      fail(`${key} still marks a win.`);
    }
  }
  for (const key of parts.winReadoutElements) {
    if (
      elementAt(refused.last, key)?.attached.some(
        (a) => "text" in a && a.text !== "",
      )
    ) {
      fail(`${key} still shows an amount.`);
    }
  }
  for (const [scene, element] of parts.reelsCellsByScene) {
    const key = `${scene}.${element}`;
    if (
      !sameValue(
        elementAt(refused.before, key)?.reels,
        elementAt(refused.last, key)?.reels,
      )
    ) {
      fail(`The reels at ${key} never come to rest.`);
    }
  }
  if (refused.page && refused.page.amount !== money(0)) {
    fail(`The page still shows ${refused.page.amount}.`);
  }
  if (refused.lifted.length > 0) fail("A symbol is still lifted.");
  if (refused.lifecycle !== "idle") fail("The spin never ended.");
  if (refused.shownBalance !== refused.balance) {
    fail("The balance is not back.");
  }
  if (refused.failures.length > 0) {
    fail(`It failed: ${refused.failures.map(String).join("; ")}`);
  }
  return problems;
}

export async function checkCelebration({
  game,
  scene,
  rounds,
  math,
  page,
  extraLibraries = [],
}: CelebrationCheckInput): Promise<string[]> {
  const problems: string[] = [];
  const scenes = scenesOf({ scene });
  const libraries = [...registry, ...extraLibraries];
  const resolved = inspectResolved(
    game,
    scenes,
    libraries,
    [...rounds.values(), ...(math?.rounds ?? [])].some(hasFall),
  );
  const hasNoReadout = resolved.winReadoutElements.size === 0;
  const parts: ResolvedParts = {
    ...resolved,
    readsPage: hasNoReadout && page?.controls === true,
  };
  if (hasNoReadout && !parts.readsPage) {
    problems.push(
      "The amount that is won is shown nowhere: the scene has no display for it, and the page has no interface.",
    );
  }
  for (const key of parts.contradictions) {
    problems.push(
      `${key} has a highlight with wins.quiet "box" and one with "amount". Give them the same word.`,
    );
  }
  const reps = selectRepresentativeRounds(
    [...rounds.values(), ...(math?.rounds ?? [])],
    parts.extraRules,
  );
  if (reps.length === 0) {
    return ["The game has no recorded winning round to test."];
  }

  const betNum = BigInt(betLevelsOf(game)[0] ?? "100");
  const seenHalfCombos = new Set<string>();
  const firstRep = reps[0]!;
  const bigWin = scaleRound(
    firstRep.round,
    BigInt(firstRep.round.wager) * 8n,
    betNum,
    firstRep.overrideRuleId,
  );
  const celebratePrelude: Prelude = { round: bigWin, mode: "celebrate" };
  const midBoxesPrelude: Prelude = { round: bigWin, mode: "mid-boxes" };
  const earlyLossPrelude: Prelude = {
    round: makeLossFrom(bigWin),
    mode: "early-loss",
  };
  const play = (
    r: RecordedRound,
    minWinSteps?: number,
    prelude?: Prelude,
    answer?: Parameters<typeof runSingleRound>[7],
  ) =>
    runSingleRound(
      game,
      scenes,
      parts,
      libraries,
      r,
      minWinSteps,
      prelude,
      answer,
    );
  /** A round that comes, which only a refused spin does not. */
  const run = async (
    r: RecordedRound,
    minWinSteps?: number,
    prelude?: Prelude,
    answerMs = 0,
  ): Promise<RunResult> => {
    const played = await play(r, minWinSteps, prelude, { ms: answerMs });
    if (played.refused) throw new Error("A settled round was not played.");
    return played;
  };

  for (const [repIndex, rep] of reps.entries()) {
    const wager = BigInt(rep.round.wager);
    const exactRound = scaleRound(rep.round, wager, betNum, rep.overrideRuleId);
    const lossRound = makeLossFrom(rep.round);
    const repCases: RepCase[] = [
      { label: `${rep.label} exact-bet`, round: exactRound, isLoss: false },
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
          round: exactRound,
          isLoss: false,
          prelude: celebratePrelude,
        },
        {
          label: `${rep.label} after-skipped-big-win loss`,
          round: lossRound,
          isLoss: true,
          prelude: celebratePrelude,
        },
        {
          label: `${rep.label} late answer after a big win`,
          round: exactRound,
          isLoss: false,
          prelude: celebratePrelude,
          answerMs: 1_500,
        },
      );
      const { refused } = await play(exactRound, undefined, celebratePrelude, {
        ms: 1_500,
        refused: true,
      });
      problems.push(
        ...checkRefused(
          `${rep.label} refused spin after a big win`,
          refused!,
          await run(lossRound, undefined, celebratePrelude, 1_500),
          parts,
        ),
      );
    }

    const runs: { entry: RepCase; result: RunResult }[] = [];
    let maxWin = 0;
    let maxPre = 0;
    for (const entry of repCases) {
      const { round, prelude, answerMs } = entry;
      const first = await run(round, undefined, prelude, answerMs);
      const result =
        prelude && !first.skippedWhilePresenting
          ? await run(round, undefined, midBoxesPrelude, answerMs)
          : first;
      if (entry.prelude) maxPre = Math.max(maxPre, result.winSteps.length);
      else maxWin = Math.max(maxWin, result.winSteps.length);
      runs.push({ entry, result });
    }

    const lossRun = await run(lossRound, maxWin);
    const preLoss =
      maxPre > 0 ? await run(lossRound, maxPre, earlyLossPrelude) : undefined;
    for (const { entry, result } of runs) {
      // Reels that waited for their answer stand elsewhere, so that loss waits too.
      const refLoss =
        entry.answerMs !== undefined && preLoss
          ? await run(lossRound, maxPre, earlyLossPrelude, entry.answerMs)
          : entry.prelude && preLoss
            ? preLoss
            : lossRun;
      problems.push(...compareCase(entry, result, refLoss, parts, scenes));
    }
  }

  // Check every unscaled round whose beginning is at or below the bet and that celebrates later.
  const seenQuietStart = new Set<string>();
  const quietStartSources: {
    readonly label: string;
    readonly round: RecordedRound;
  }[] = [];
  for (const [name, round] of rounds.entries()) {
    if (!hasQuietBeginning(round)) continue;
    const key = canonicalJson(round);
    if (seenQuietStart.has(key)) continue;
    seenQuietStart.add(key);
    quietStartSources.push({ label: `unscaled ${name}`, round });
  }
  for (const [index, round] of (math?.rounds ?? []).entries()) {
    if (!hasQuietBeginning(round)) continue;
    const key = canonicalJson(round);
    if (seenQuietStart.has(key)) continue;
    seenQuietStart.add(key);
    quietStartSources.push({ label: `unscaled package round ${index}`, round });
  }
  for (const { label, round } of quietStartSources) {
    const quietUntilCursor = firstAboveBetEvalIndex(round);
    if (quietUntilCursor === undefined) continue;
    const quietRun = await run(round);
    const lossRound = makeLossFrom(round);
    const lossRun = await run(lossRound, quietRun.winSteps.length);
    problems.push(
      ...compareCase(
        { label, round, isLoss: false, quietUntilCursor },
        quietRun,
        lossRun,
        parts,
        scenes,
      ),
    );
  }

  // Verify shown win amounts never decrease within a round and end at the round's total, in both layouts.
  const seenMonotonic = new Set<string>();
  const monotonicSources: {
    readonly label: string;
    readonly round: RecordedRound;
  }[] = [];
  for (const [name, round] of rounds.entries()) {
    if (winningStepCount(round) === 0) continue;
    const key = canonicalJson(round);
    if (seenMonotonic.has(key)) continue;
    seenMonotonic.add(key);
    monotonicSources.push({ label: `monotonic ${name}`, round });
  }
  for (const [index, round] of (math?.rounds ?? []).entries()) {
    if (winningStepCount(round) < 2) continue;
    const key = canonicalJson(round);
    if (seenMonotonic.has(key)) continue;
    seenMonotonic.add(key);
    monotonicSources.push({
      label: `monotonic package round ${index}`,
      round,
    });
  }
  problems.push(
    ...(await checkMonotonicAmounts(
      game,
      scenes,
      parts,
      libraries,
      monotonicSources,
    )),
  );
  return problems;
}
