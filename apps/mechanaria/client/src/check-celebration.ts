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
 *   color, continuous visibility, single fade-in <= 160 ms, multi-line dim >= 0.55 / restore,
 *   monotonic leave; non-box drawings compared as an ordered list), (2) win amount (empty
 *   until boxes finish, then formatted amount at rest scale/look), (3) balance (pre/post-pay
 *   at rest scale/look), and (4) button opacities seen in the losing round (equal at idle).
 * - Not checked: rendered pixels (covered by browser tests) and individual voice identity when
 *   two overlapping voices of the same sound ID play and one stops.
 */
import type {
  Json,
  Library,
  ReferenceTarget,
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
  readonly rounds: ReadonlyMap<string, RecordedRound>;
  readonly math?: { readonly rounds: readonly RecordedRound[] };
  readonly extraLibraries?: readonly Library[];
}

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

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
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
  const winReadoutElements = new Set<string>();
  const balanceReadoutElements = new Set<string>();
  const buttonElements = new Set<string>();
  const extraRules = new Set<string>();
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
        const cells = ref["cells"] ?? ref["root"];
        if (cells && "scene" in cells) {
          reelsCellsByScene.set(cells.scene, cells.element);
        }
      } else if (lib === "mechanaria-win-highlight-frontend") {
        add(highlightElements, ref["cells"] ?? ref["root"]);
      } else if (lib === "mechanaria-counter-frontend") {
        add(winReadoutElements, ref["value"] ?? ref["root"]);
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

type ResolvedParts = ReturnType<typeof inspectResolved>;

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
  readonly cellsAtStart: number;
  lastOpacity: number;
  phase:
    | "rising"
    | "standing"
    | "dimming"
    | "dimmed"
    | "restoring"
    | "held"
    | "leaving";
  reachedFull: boolean;
  left: boolean;
}

type Prelude = {
  readonly round: RecordedRound;
  readonly mode: "celebrate" | "mid-boxes" | "early-loss";
};

async function runSingleRound(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  parts: ResolvedParts,
  libraries: readonly Library[],
  round: RecordedRound,
  minWinSteps?: number,
  prelude?: Prelude,
) {
  const betLevels = betLevelsOf(game);
  const defaultBet = betLevels[0] ?? "100";
  const session = {
    sessionId: "a".repeat(32),
    balance: "100000",
    currency: "EUR",
    language: "en",
    rules: { betLevels, minimumSpinMs: 0, autoplay: false, turbo: false },
  };
  const queue = prelude ? [prelude.round, round] : [round];
  let queueIndex = 0;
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
        const bet = typeof req["bet"] === "string" ? req["bet"] : defaultBet;
        const served = queue[Math.min(queueIndex++, queue.length - 1)]!;
        const win = toMinorUnits(served.total, bet, served.wager) ?? "0";
        runningBalance = runningBalance - BigInt(bet) + BigInt(win);
        return Promise.resolve({
          outcome: "settled",
          requestId:
            typeof req["requestId"] === "string" ? req["requestId"] : "",
          bet,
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
  const spinAndStart = async () => {
    input.press(parts.spinButton);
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

  let skippedWhilePresenting = false;
  if (prelude) {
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
        const winText = [...parts.winReadoutElements].some((k) =>
          elementAt(snap, k)?.attached.some(
            (a) => "text" in a && a.text !== "",
          ),
        );
        return (
          (read("round.cursor") as number) >= preTarget &&
          (game.stage.some((id) => stage.lifted(id).length > 0) ||
            stage.playedClips.length > clipsAt ||
            winText)
        );
      });
    }
    skippedWhilePresenting = read("lifecycle") === "presenting";
    if (skippedWhilePresenting) input.press(parts.spinButton);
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
      lifecycle: read("lifecycle"),
      snapshot: stage.snapshot(),
      clips: stage.playedClips.slice(lastClip).map(clipOf),
      sounds: audio.started().slice(lastSound),
      playingSounds: [...audio.playing()],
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

  const intermediateTotals = [
    ...new Set(
      round.events
        .filter((e) => e.payload.kind === "award-applied")
        .map(
          (e) => toMinorUnits(e.runningTotal, defaultBet, round.wager) ?? "0",
        ),
    ),
  ];

  return {
    restSnapshot,
    spinSteps,
    winSteps,
    failures,
    idleAtMs,
    lifecycle: read("lifecycle"),
    expectedWin: winMinor,
    settledWin: read("settled.win"),
    shownWin: read("shown.win"),
    settledBalance: read("settled.balance"),
    shownBalance: read("shown.balance"),
    prePayBalance: bal(0n),
    postPayBalance: bal(BigInt(winMinor)),
    intermediateBalances: intermediateTotals.map((m) => bal(BigInt(m))),
    intermediateWins: intermediateTotals.map((m) =>
      m === "0" ? "" : formatMoney(m, fmt),
    ),
    formattedWin: winMinor === "0" ? "" : formatMoney(winMinor, fmt),
    highlightGrids,
    skippedWhilePresenting,
  };
}

type RunResult = Awaited<ReturnType<typeof runSingleRound>>;
type RecordedStep = RunResult["winSteps"][number];

interface RepCase {
  readonly label: string;
  readonly round: RecordedRound;
  readonly isLoss: boolean;
  readonly prelude?: Prelude;
}

function compareCase(
  { label, round, isLoss }: RepCase,
  quiet: RunResult,
  loss: RunResult,
  parts: ResolvedParts,
): string[] {
  const issues = new Set<string>();
  const fail = (msg: string) => issues.add(`[${label}] ${msg}`);
  for (const [tag, run] of [
    ["Quiet", quiet],
    ["Losing", loss],
  ] as const) {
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

  const accepted = acceptedWins(round);
  const hasCascade = round.events.some(
    (e) => e.payload.kind === "grid-transformed",
  );
  const evalWaves = round.events
    .flatMap((e) =>
      e.payload.kind === "win-rules-evaluated"
        ? [e.payload.candidates.filter((c) => c.disposition === "accepted")]
        : [],
    )
    .filter((c) => c.length > 0);
  const multiLine = accepted.length > 1;
  const winningCells = new Map<string, readonly [number, number]>();
  for (const c of accepted) {
    for (const [reel, row] of c.positions) {
      winningCells.set(`${reel},${row}`, [reel, row]);
    }
  }
  // Plan-fixed timing: 1 line -> 600 ms (±1 frame, or up to 640 ms with grid-transformed); several -> (600..1,200 ms + 1 frame) per wave.
  if (!isLoss && parts.highlightElements.size > 0) {
    if (evalWaves.length > 1) {
      const minMs = evalWaves.length * 584;
      const maxMs = evalWaves.reduce(
        (sum, wave) => sum + (wave.length > 1 ? 1216 : 616) + 24,
        0,
      );
      if (quiet.idleAtMs < minMs || quiet.idleAtMs > maxMs) {
        fail(
          `Cascading quiet duration ${quiet.idleAtMs} ms outside (${minMs}..${maxMs} ms).`,
        );
      }
    } else if (
      !multiLine &&
      (quiet.idleAtMs < 584 || quiet.idleAtMs > (hasCascade ? 640 : 616))
    ) {
      fail(
        `Single-line quiet duration ${quiet.idleAtMs} ms outside 600 ms (±1 frame).`,
      );
    } else if (
      multiLine &&
      (quiet.idleAtMs <= 600 || quiet.idleAtMs > (hasCascade ? 1240 : 1216))
    ) {
      fail(
        `Multi-line quiet duration ${quiet.idleAtMs} ms outside (600..1,200 ms + 1 frame).`,
      );
    }
  }

  const expectedBoxes = new Map<string, { cellKey: string; cell: Box }[]>();
  for (const key of parts.highlightElements) {
    const grid = quiet.highlightGrids.get(key);
    const list: { cellKey: string; cell: Box }[] = [];
    for (const [cellKey, [reel, row]] of winningCells) {
      const cell = grid?.[reel]?.[row];
      if (cell) list.push({ cellKey, cell });
    }
    expectedBoxes.set(key, list);
  }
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

  const boxColors = new Map<string, string>();
  const boxTracks = new Map<string, Map<string, BoxTrack>>();
  const cellsDrawn = new Set<string>();
  const everDrawn = new Set<string>();
  let sawWinAmount = false;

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

    const falling = delta < -eps;
    const flat = Math.abs(delta) <= eps;
    const pulse = (where: string) => `box pulsed ${where} (${prev} -> ${op})`;
    const tryDim = (where: string) => {
      if (!multiLine || cellsDrawn.size <= track.cellsAtStart)
        return pulse(where);
      if (op < 0.55 - eps) return `box dimmed below 0.55 (${op})`;
      track.phase = "dimming";
      return undefined;
    };

    switch (track.phase) {
      case "rising":
        if (falling) return tryDim("while rising");
        if (op >= 1 - eps) track.phase = "standing";
        else if (atMs - track.firstAtMs > 160) {
          return `box did not reach full opacity within 160 ms (opacity=${op})`;
        }
        return undefined;
      case "standing":
        if (!multiLine) {
          return Math.abs(op - 1) > eps || !flat
            ? pulse("while standing")
            : undefined;
        }
        if (flat) return undefined;
        return falling ? tryDim("while standing") : pulse("while standing");
      case "dimming":
      case "dimmed":
        if (falling) {
          if (track.phase === "dimmed") return pulse("after dimming");
          return op < 0.55 - eps ? `box dimmed below 0.55 (${op})` : undefined;
        }
        if (flat) {
          track.phase = "dimmed";
          return undefined;
        }
        if (cellsDrawn.size < winningCells.size)
          return pulse("before all lines stood");
        track.phase = op >= 1 - eps ? "held" : "restoring";
        return undefined;
      case "restoring":
        if (falling) return pulse("after restoring");
        if (flat || op >= 1 - eps) track.phase = "held";
        return undefined;
      default:
        return flat ? undefined : pulse("while held");
    }
  };

  const checkHighlight = (
    key: string,
    q: RecordedStep,
    qAtt: readonly Attached[],
    lAtt: readonly Attached[],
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

    // Take valid plain boxes out of qShapes first; the remaining drawing list must equal lShapes in order.
    const expected = expectedBoxes.get(key) ?? [];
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
        cellsDrawn.add(res.cellKey);
        everDrawn.add(res.cellKey);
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
          cellsAtStart: cellsDrawn.size,
          lastOpacity: box.opacity,
          phase: q.lifecycle === "idle" ? "leaving" : "rising",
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
        q.lifecycle === "idle",
      );
      if (fault) fail(`${fault} on ${key}`);
    }
    for (const [cellKey, track] of tracks) {
      if (seen.has(cellKey)) continue;
      if (q.lifecycle === "idle") {
        track.left = true;
      } else if (hasCascade && boxes.length === 0) {
        tracks.clear();
        cellsDrawn.clear();
        break;
      } else {
        fail(
          `Box ${cellKey} disappeared before leaving on ${key} at ${q.atMs} ms`,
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
  ) => {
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
        if (kind === "balance") {
          const atIdle = step.lifecycle === "idle" && step.phase === "win";
          const ok = atIdle
            ? text === run.postPayBalance
            : text === run.prePayBalance ||
              text === run.postPayBalance ||
              (hasCascade &&
                side === "quiet" &&
                quiet.intermediateBalances.includes(text));
          if (!ok) fail(`Unexpected balance "${text}" (${side}) on ${key}`);
        } else if (side === "loss" || isLoss || step.phase === "spin") {
          if (text !== "") {
            fail(`Unexpected win text "${text}" (${side}) on ${key}`);
          }
        } else if (step.lifecycle !== "idle") {
          if (
            text !== "" &&
            !(hasCascade && quiet.intermediateWins.includes(text))
          ) {
            fail(
              `Win amount "${text}" before boxes finished (${step.atMs}/${quiet.idleAtMs} ms) on ${key}`,
            );
          }
        } else if (text !== quiet.formattedWin) {
          fail(
            `Unexpected win amount "${text}" (expected "${quiet.formattedWin}") on ${key}`,
          );
        } else {
          sawWinAmount = true;
        }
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
  ) => {
    const key = `${sceneId}.${elId}`;
    const rEl = quiet.restSnapshot.scenes[sceneId]?.elements[elId];
    const { pose: qPose, attached: qAtt, ...qRest } = qEl;
    const { pose: lPose, attached: lAtt, ...lRest } = lEl;
    const isCascadeReels =
      (hasCascade || label.includes("after-skipped-big-win")) &&
      parts.reelsCellsByScene.get(sceneId) === elId;
    if (!isCascadeReels && !sameValue(qRest, lRest)) {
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
      checkHighlight(key, q, qAtt, lAtt);
    } else if (parts.winReadoutElements.has(key) && rEl) {
      checkReadout(key, "win", q, l, qAtt, lAtt, rEl.attached);
    } else if (parts.balanceReadoutElements.has(key) && rEl) {
      checkReadout(key, "balance", q, l, qAtt, lAtt, rEl.attached);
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
    for (let i = 0; i < Math.max(qSteps.length, lSteps.length); i++) {
      const q = qSteps[Math.min(i, qSteps.length - 1)];
      const l = lSteps[Math.min(i, lSteps.length - 1)];
      if (!q || !l) continue;
      reportDiff(fail, "Clip", q.clips, l.clips);
      reportDiff(fail, "Sound", q.sounds, l.sounds);
      reportDiff(fail, "Playing sound", q.playingSounds, l.playingSounds);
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
          else checkElement(sceneId, elId, q, l, qEl, lEl);
        }
      }
    }
  }

  if (!isLoss) {
    if (everDrawn.size === 0) fail("No plain win box was shown.");
    else {
      for (const cellKey of winningCells.keys()) {
        if (!everDrawn.has(cellKey)) {
          fail(`Missing plain box for winning cell ${cellKey}.`);
        }
      }
    }
    if (!multiLine) {
      for (const [key, tracks] of boxTracks) {
        for (const [cellKey, track] of tracks) {
          if (!track.reachedFull) {
            fail(
              `Single-line box ${key}:${cellKey} never reached full opacity.`,
            );
          }
        }
      }
    }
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
  return [...issues];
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
  const run = (r: RecordedRound, minWinSteps?: number, prelude?: Prelude) =>
    runSingleRound(game, scenes, parts, libraries, r, minWinSteps, prelude);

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
      );
    }

    const runs: { entry: RepCase; result: RunResult }[] = [];
    let maxWin = 0;
    let maxPre = 0;
    for (const entry of repCases) {
      const first = await run(entry.round, undefined, entry.prelude);
      const result =
        entry.prelude && !first.skippedWhilePresenting
          ? await run(entry.round, undefined, midBoxesPrelude)
          : first;
      if (entry.prelude) maxPre = Math.max(maxPre, result.winSteps.length);
      else maxWin = Math.max(maxWin, result.winSteps.length);
      runs.push({ entry, result });
    }

    const lossRun = await run(lossRound, maxWin);
    const preLoss =
      maxPre > 0 ? await run(lossRound, maxPre, earlyLossPrelude) : undefined;
    for (const { entry, result } of runs) {
      const refLoss = entry.prelude && preLoss ? preLoss : lossRun;
      problems.push(...compareCase(entry, result, refLoss, parts));
    }
  }
  return problems;
}
