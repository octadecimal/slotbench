import {
  mustPass,
  sameJson,
  type Json,
  type Library,
  type ReferenceTarget,
} from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import {
  blocksOf,
  buildGraph,
  orchestrationsIn,
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
} from "mechanaria-engine-core/graph";
import type { MathFacts } from "mechanaria-engine-core/math";
import { formatMoney } from "mechanaria-engine-core/money";
import {
  clock,
  createStandInClock,
} from "mechanaria-engine-core/systems/clock";
import {
  assets,
  createStandInAssets,
} from "mechanaria-engine-core/systems/frontend/assets";
import {
  audio,
  createStandInAudio,
} from "mechanaria-engine-core/systems/frontend/audio";
import {
  createStandInInput,
  input,
} from "mechanaria-engine-core/systems/frontend/input";
import { network } from "mechanaria-engine-core/systems/frontend/network";
import {
  createStandInStage,
  stage,
  type Pose,
  type Shape,
  type StageMotionPlay,
  type StandInStage,
} from "mechanaria-engine-core/systems/frontend/stage";
import { createEngine } from "mechanaria-engine-core/walk";
import { toMinorUnits, type RecordedRound } from "mechanaria-engine-core/wire";
import { restBoxes, type Scene } from "mechanaria-engine-frontend/scene";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import { scenesOf } from "./game-parts.ts";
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

const settle = async () => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
};

const refKey = (ref: ReferenceTarget | undefined): string | undefined =>
  ref && "scene" in ref ? `${ref.scene}.${ref.element}` : undefined;

const betLevelsOf = (game: Game): string[] => {
  const operator = game.backend.children["operator"];
  const raw =
    operator && "settings" in operator
      ? operator.settings["betLevels"]
      : undefined;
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
  readonly highlightTime: number;
  readonly highlightMaxTime: number;
}

function inspectResolved(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  libraries: readonly Library[],
): ResolvedParts {
  const world = {
    libraries,
    systems: [stage, assets, audio, input, network, clock].map(
      ({ descriptor }) => descriptor,
    ),
    engineFields,
  };
  const { top } = resolveGraph(game, "frontend", world, scenes);
  const reelsCellsByScene = new Map<string, string>();
  const highlightElements = new Set<string>();
  const winReadoutElements = new Set<string>();
  const balanceReadoutElements = new Set<string>();
  const buttonElements = new Set<string>();
  let spinButton:
    { readonly scene: string; readonly element: string } | undefined;
  let fallbackButton:
    { readonly scene: string; readonly element: string } | undefined;
  let highlightTime = 600;
  let highlightMaxTime = 1200;

  const visitModule = (mod: ResolvedModule, parent: ResolvedGroup) => {
    const lib = mod.library.descriptor.name;
    if (lib === "mechanaria-reels-frontend") {
      const cells = mod.references["cells"] ?? mod.references["root"];
      if (cells && "scene" in cells) {
        reelsCellsByScene.set(cells.scene, cells.element);
      }
    } else if (lib === "mechanaria-win-highlight-frontend") {
      const key = refKey(mod.references["cells"] ?? mod.references["root"]);
      if (key) highlightElements.add(key);
      if (typeof mod.settings["time"] === "number") {
        highlightTime = mod.settings["time"];
      }
      if (typeof mod.settings["maxTime"] === "number") {
        highlightMaxTime = mod.settings["maxTime"];
      }
    } else if (lib === "mechanaria-counter-frontend") {
      const key = refKey(mod.references["value"] ?? mod.references["root"]);
      if (key) winReadoutElements.add(key);
    } else if (lib === "mechanaria-label-frontend") {
      if (
        mod.settings["format"] !== "none" &&
        mod.settings["shows"] === "shown.balance"
      ) {
        const key = refKey(mod.references["value"] ?? mod.references["root"]);
        if (key) balanceReadoutElements.add(key);
      }
    } else if (lib === "mechanaria-button-frontend") {
      const rootRef = mod.references["root"];
      const faceRef = mod.references["face"];
      const rootKey = refKey(rootRef);
      const faceKey = refKey(faceRef);
      if (rootKey) buttonElements.add(rootKey);
      if (faceKey) buttonElements.add(faceKey);
      if (rootRef && "scene" in rootRef) {
        const childName = Object.entries(parent.children).find(
          ([, c]) => c === mod,
        )?.[0];
        const callsRequestRound = orchestrationsIn(parent).some(
          (entry) =>
            entry.group === parent &&
            entry.orchestration.on !== undefined &&
            "target" in entry.orchestration.on &&
            entry.orchestration.on.target === childName &&
            entry.orchestration.on.event === "pressed" &&
            blocksOf(entry).some(
              ({ block }) =>
                block.block === "call" &&
                block.target === "network" &&
                block.trigger === "requestRound",
            ),
        );
        if (callsRequestRound) {
          spinButton = { scene: rootRef.scene, element: rootRef.element };
        } else if (!fallbackButton && mod.settings["step"] === "none") {
          fallbackButton = { scene: rootRef.scene, element: rootRef.element };
        }
      }
    }
  };

  const walkGroup = (group: ResolvedGroup) => {
    for (const child of Object.values(group.children)) {
      if ("library" in child) visitModule(child, group);
      else walkGroup(child);
    }
  };
  walkGroup(top);

  const firstScene = game.stage[0] ?? Object.keys(scenes)[0] ?? "";
  return {
    reelsCellsByScene,
    highlightElements,
    winReadoutElements,
    balanceReadoutElements,
    buttonElements,
    spinButton: spinButton ??
      fallbackButton ?? { scene: firstScene, element: "spin-button" },
    highlightTime,
    highlightMaxTime,
  };
}

function extraRuleIdsFromGame(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  libraries: readonly Library[],
): string[] {
  const found = new Set<string>();
  const world = {
    libraries,
    systems: [stage, assets, audio, input, network, clock].map(
      ({ descriptor }) => descriptor,
    ),
    engineFields,
  };
  const { top } = resolveGraph(game, "frontend", world, scenes);
  for (const orch of orchestrationsIn(top)) {
    for (const { block } of blocksOf(orch)) {
      if (block.block !== "if" || block.condition.is !== "equal") continue;
      const { left, right } = block.condition;
      if (
        "from" in left &&
        left.from.endsWith(".ruleId") &&
        "value" in right &&
        typeof right.value === "string"
      ) {
        found.add(right.value);
      } else if (
        "from" in right &&
        right.from.endsWith(".ruleId") &&
        "value" in left &&
        typeof left.value === "string"
      ) {
        found.add(left.value);
      }
    }
  }
  return [...found];
}

function selectRepresentativeRounds(
  pool: readonly RecordedRound[],
  extraRules: readonly string[],
): { label: string; round: RecordedRound; overrideRuleId?: string }[] {
  const winning = pool.filter(
    (r) =>
      r.total !== "0" &&
      r.events.some((e) => e.payload.kind === "award-applied"),
  );
  if (winning.length === 0) return [];

  const chosen: {
    label: string;
    round: RecordedRound;
    overrideRuleId?: string;
  }[] = [];
  const seenCombos = new Set<string>();
  const seenRuleSymbol = new Set<string>();
  const seenRules = new Set<string>();

  for (const round of winning) {
    const winEval = round.events.find(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    if (!winEval || winEval.payload.kind !== "win-rules-evaluated") continue;
    const accepted = winEval.payload.candidates.filter(
      (c) => c.disposition === "accepted",
    );
    if (accepted.length === 0) continue;
    const combo = accepted
      .map((c) => c.ruleId)
      .sort()
      .join("+");
    const pairs = accepted.map((c) => `${c.ruleId}:${c.symbolId}`);
    const isNewCombo = !seenCombos.has(combo);
    const newPair = pairs.find((p) => !seenRuleSymbol.has(p));
    if (isNewCombo || newPair) {
      seenCombos.add(combo);
      for (const p of pairs) seenRuleSymbol.add(p);
      for (const c of accepted) seenRules.add(c.ruleId);
      const label = isNewCombo
        ? `${combo} (${accepted[0]!.symbolId})`
        : newPair!;
      chosen.push({ label, round });
    }
  }

  for (const ruleId of extraRules) {
    if (!seenRules.has(ruleId)) {
      chosen.push({
        label: ruleId,
        round: winning[0]!,
        overrideRuleId: ruleId,
      });
    }
  }
  return chosen;
}

function findElementVisible(
  elements: Scene["elements"],
  id: string,
): boolean | undefined {
  for (const el of elements) {
    if (el.id === id) return el.placement.visible;
    if (el.children.length > 0) {
      const nested = findElementVisible(el.children, id);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function clipKey(play: StageMotionPlay): string {
  const pos = play.position
    ? `@${play.position.column},${play.position.row}`
    : "";
  if (play.subject.kind === "symbol") {
    return `${play.clip} [symbol:${play.subject.id}${pos}]`;
  }
  if (play.subject.kind === "element") {
    return `${play.clip} [element:${play.subject.id}${pos}]`;
  }
  return `${play.clip} [scene${pos}]`;
}

function plainBoxFault(shape: Shape): string | undefined {
  if (shape.shape !== "rectangle") return `shape "${shape.shape}"`;
  if (shape.fill !== undefined) return "fill";
  if (typeof shape.line !== "string") return "gradient or missing line";
  if (shape.blend !== undefined && shape.blend !== "normal") {
    return `blend "${shape.blend}"`;
  }
  if (shape.shadow !== undefined) return "shadow";
  if (shape.openings !== undefined) return "openings";
  if (shape.dash !== undefined) return "dash";
  if (shape.clip !== undefined) return "clip";
  return undefined;
}

function diffMultiset(
  a: readonly string[],
  b: readonly string[],
): { onlyA: string[]; onlyB: string[] } {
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

interface Snapshot {
  readonly poses: ReadonlyMap<string, Pose>;
  readonly texts: ReadonlyMap<string, { text: string; scale: number }>;
  readonly shapes: ReadonlyMap<string, readonly Shape[]>;
  readonly lifted: readonly string[];
  readonly looks: ReadonlyMap<string, string | null>;
}

function captureSnapshot(
  stage: StandInStage,
  elementsByScene: ReadonlyMap<string, readonly string[]>,
  stageScenes: readonly string[],
): Snapshot {
  const poses = new Map<string, Pose>();
  const texts = new Map<string, { text: string; scale: number }>();
  const shapes = new Map<string, readonly Shape[]>();
  for (const [sceneId, elementIds] of elementsByScene) {
    for (const elementId of elementIds) {
      const key = `${sceneId}.${elementId}`;
      const part = stage.system.element({ scene: sceneId, element: elementId });
      poses.set(key, { ...part.pose });
      const attached = stage.attached(part);
      let hasText = false;
      const textParts: string[] = [];
      let scale = 1;
      const shapeList: Shape[] = [];
      for (const item of attached) {
        if ("text" in item) {
          hasText = true;
          textParts.push(item.text);
          scale = item.scale ?? 1;
        } else if ("shapes" in item) {
          shapeList.push(...item.shapes);
        }
      }
      if (hasText) texts.set(key, { text: textParts.join(""), scale });
      if (shapeList.length > 0) shapes.set(key, shapeList);
    }
  }
  const lifted = stageScenes.flatMap((sceneId) =>
    stage
      .lifted(sceneId)
      .map(({ column, row }) => `${sceneId}@${column},${row}`),
  );
  const looks = new Map<string, string | null>(
    stageScenes.map((sceneId) => {
      const value = stage.running.read("look", { scene: sceneId });
      return [sceneId, typeof value === "string" ? value : null];
    }),
  );
  return { poses, texts, shapes, lifted, looks };
}

async function runSingleRound(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  parts: ResolvedParts,
  libraries: readonly Library[],
  round: RecordedRound,
  minStepsAfterRest?: number,
  prelude?: { readonly round: RecordedRound; readonly skipAfterMs: number },
) {
  const clockSystem = createStandInClock();
  const failures: unknown[] = [];
  const report = (failure: unknown) => failures.push(failure);
  const elementsByScene = new Map(
    Object.entries(scenes).map(([id, s]) => [
      id,
      [...restBoxes(s)].map(([name]) => name),
    ]),
  );
  const stageSystem = createStandInStage(
    clockSystem.system,
    Object.fromEntries(
      Object.entries(scenes).map(([id, s]) => {
        const boxes = [...restBoxes(s)];
        const { opening, columns, rows } = s.grid;
        const reelsEl =
          parts.reelsCellsByScene.get(id) ??
          (boxes.some(([n]) => n === "reel-cells")
            ? "reel-cells"
            : boxes[0]![0]);
        return [
          id,
          {
            elements: Object.fromEntries(
              boxes.map(([name, { own }]) => [
                name,
                {
                  ...own,
                  visible: findElementVisible(s.elements, name) ?? true,
                },
              ]),
            ),
            reels: {
              element: reelsEl,
              opening,
              columns,
              rows,
              symbols: [...s.symbols.keys()],
            },
            ...(s.looks && { looks: [...s.looks.keys()] }),
            ...(s.clips && { clips: s.clips }),
          },
        ];
      }),
    ),
    game.stage,
  );
  const inputSystem = createStandInInput();
  const audioSystem = createStandInAudio(clockSystem.system, game.sounds, {
    scenes: game.scenes,
    stage: stageSystem,
  });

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
      turbo: false,
    },
  };
  const winMinor = toMinorUnits(round.total, defaultBet, round.wager) ?? "0";
  const roundQueue = prelude ? [prelude.round, round] : [round];
  let roundCursor = 0;
  let runningBalance = 100_000n;
  const networkSystem = createNetwork({
    clock: clockSystem.system,
    storage: () => ({ getItem: () => null, setItem: () => {} }),
    report,
    post: (path, message) => {
      if (path === "/api/session") return Promise.resolve(session);
      const req = message as Readonly<Record<string, unknown>>;
      const requestId =
        typeof req["requestId"] === "string" ? req["requestId"] : "";
      const actualBet =
        typeof req["bet"] === "string" ? req["bet"] : defaultBet;
      const served =
        roundQueue[Math.min(roundCursor++, roundQueue.length - 1)]!;
      const actualWin =
        toMinorUnits(served.total, actualBet, served.wager) ?? "0";
      runningBalance = runningBalance - BigInt(actualBet) + BigInt(actualWin);
      return Promise.resolve({
        outcome: "settled",
        requestId,
        bet: actualBet,
        balance: String(runningBalance),
        round: served,
      });
    },
  });

  const graph = mustPass(
    "The graph",
    buildGraph({
      game,
      side: "frontend",
      libraries,
      systems: [
        clockSystem,
        stageSystem,
        audioSystem,
        inputSystem,
        networkSystem,
        createStandInAssets({}),
      ],
      engineFields,
      scenes,
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clockSystem.system, report });
  inputSystem.running.listen((event) => {
    if (event === "skipPressed") engine.skip();
  });
  networkSystem.start(engine);
  const read = (field: string) => graph.model.reader.read(field);
  for (let i = 0; i < 100 && read("lifecycle") !== "idle"; i++) {
    await settle();
    clockSystem.advance(16);
  }

  if (prelude) {
    const preAward = prelude.round.events.findIndex(
      (e) => e.payload.kind === "award-applied",
    );
    const preTarget =
      preAward >= 0
        ? preAward
        : prelude.round.events.findIndex(
            (e) => e.payload.kind === "win-rules-evaluated",
          );
    inputSystem.press(parts.spinButton);
    for (let i = 0; i < 200 && read("lifecycle") !== "presenting"; i++) {
      await settle();
      clockSystem.advance(16);
    }
    for (let i = 0; i < 500; i++) {
      await settle();
      if ((read("round.cursor") as number) >= preTarget) break;
      clockSystem.advance(16);
    }
    for (let t = 0; t < prelude.skipAfterMs; t += 16) {
      await settle();
      clockSystem.advance(16);
    }
    if (read("lifecycle") === "presenting") {
      inputSystem.press(parts.spinButton);
    }
    for (let i = 0; i < 100 && read("lifecycle") !== "idle"; i++) {
      await settle();
      clockSystem.advance(16);
    }
  }

  inputSystem.press(parts.spinButton);
  for (let i = 0; i < 200 && read("lifecycle") !== "presenting"; i++) {
    await settle();
    clockSystem.advance(16);
  }

  const winEvalIndex = round.events.findIndex(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  let lastClip = stageSystem.playedClips.length;
  let lastSound = audioSystem.started().length;
  const spinLifted: (readonly string[])[] = [];

  const buttonOpacities = new Map<string, Set<number>>();
  const recordButtons = () => {
    for (const key of parts.buttonElements) {
      const dot = key.indexOf(".");
      if (dot < 0) continue;
      const part = stageSystem.system.element({
        scene: key.slice(0, dot),
        element: key.slice(dot + 1),
      });
      let set = buttonOpacities.get(key);
      if (!set) {
        set = new Set();
        buttonOpacities.set(key, set);
      }
      set.add(part.pose.opacity);
    }
  };

  for (let i = 0; i < 500; i++) {
    await settle();
    recordButtons();
    spinLifted.push(
      game.stage.flatMap((sceneId) =>
        stageSystem
          .lifted(sceneId)
          .map(({ column, row }) => `${sceneId}@${column},${row}`),
      ),
    );
    if ((read("round.cursor") as number) >= winEvalIndex) break;
    clockSystem.advance(16);
    lastClip = stageSystem.playedClips.length;
    lastSound = audioSystem.started().length;
  }

  const restStart = clockSystem.system.now();
  let idleAtMs: number | undefined;
  const steps: {
    readonly atMs: number;
    readonly lifecycle: Json;
    readonly snapshot: Snapshot;
    readonly clips: readonly string[];
    readonly sounds: readonly string[];
  }[] = [];

  for (let elapsed = 0; elapsed <= 30_000; elapsed += 16) {
    await settle();
    const lifecycle = read("lifecycle");
    const atMs = clockSystem.system.now() - restStart;
    if (lifecycle === "idle" && idleAtMs === undefined) idleAtMs = atMs;
    const clips = stageSystem.playedClips.slice(lastClip).map(clipKey);
    lastClip = stageSystem.playedClips.length;
    const sounds = audioSystem.started().slice(lastSound);
    lastSound = audioSystem.started().length;

    steps.push({
      atMs,
      lifecycle,
      snapshot: captureSnapshot(stageSystem, elementsByScene, game.stage),
      clips,
      sounds,
    });

    const enoughSteps =
      minStepsAfterRest === undefined || steps.length >= minStepsAfterRest;
    if (idleAtMs !== undefined && atMs - idleAtMs >= 2000 && enoughSteps) break;
    clockSystem.advance(16);
  }

  return {
    steps,
    failures,
    idleAtMs,
    buttonOpacities,
    spinLifted,
    lifecycle: read("lifecycle"),
    settledWin: read("settled.win"),
    shownWin: read("shown.win"),
    settledBalance: read("settled.balance"),
    shownBalance: read("shown.balance"),
    formattedWin:
      winMinor === "0"
        ? ""
        : formatMoney(winMinor, {
            currency: session.currency,
            language: session.language,
          }),
  };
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
  const pool = [...rounds.values(), ...(math?.rounds ?? [])];
  const reps = selectRepresentativeRounds(
    pool,
    extraRuleIdsFromGame(game, scenes, libraries),
  );
  if (reps.length === 0) {
    return ["The game has no recorded winning round to test."];
  }

  const bet = betLevelsOf(game)[0] ?? "100";
  const betNum = BigInt(bet);
  const cases: {
    label: string;
    round: RecordedRound;
    isLoss?: boolean;
    prelude?: { readonly round: RecordedRound; readonly skipAfterMs: number };
  }[] = reps.flatMap(({ label, round, overrideRuleId }) => {
    const wager = BigInt(round.wager);
    return [
      {
        label: `${label} exact-bet`,
        round: scaleRound(round, wager, betNum, overrideRuleId),
      },
      {
        label: `${label} half-bet`,
        round: scaleRound(round, wager / 2n, betNum, overrideRuleId),
      },
    ];
  });

  // Skip-carryover cases (#908): a big win skipped mid-celebration, immediately followed
  // by a quiet round or a loss, must leave no lifted symbol or ease-to-rest behind.
  const firstRep = reps[0]!;
  const firstWager = BigInt(firstRep.round.wager);
  const bigWin = scaleRound(
    firstRep.round,
    firstWager * 8n,
    betNum,
    firstRep.overrideRuleId,
  );
  cases.push(
    {
      label: `${firstRep.label} after-skipped-big-win quiet`,
      round: scaleRound(
        firstRep.round,
        firstWager,
        betNum,
        firstRep.overrideRuleId,
      ),
      prelude: { round: bigWin, skipAfterMs: 160 },
    },
    {
      label: `${firstRep.label} after-skipped-big-win loss`,
      round: makeLossFrom(firstRep.round),
      isLoss: true,
      prelude: { round: bigWin, skipAfterMs: 160 },
    },
  );

  for (const { label, round, isLoss, prelude } of cases) {
    const lossRound = isLoss ? round : makeLossFrom(round);
    const quiet = await runSingleRound(
      game,
      scenes,
      parts,
      libraries,
      round,
      undefined,
      prelude,
    );
    const loss = await runSingleRound(
      game,
      scenes,
      parts,
      libraries,
      lossRound,
      quiet.steps.length,
    );

    const spinLiftIssues = new Set<string>();
    const spinSteps = Math.max(quiet.spinLifted.length, loss.spinLifted.length);
    for (let i = 0; i < spinSteps; i++) {
      const qLifted = quiet.spinLifted[i] ?? [];
      const lLifted = loss.spinLifted[i] ?? [];
      const d = diffMultiset(qLifted, lLifted);
      for (const cell of d.onlyA) {
        spinLiftIssues.add(
          `[${label}] Lifted symbol lingered during spin: ${cell}`,
        );
      }
      for (const cell of d.onlyB) {
        spinLiftIssues.add(
          `[${label}] Lifted symbol in loss only during spin: ${cell}`,
        );
      }
    }
    problems.push(...spinLiftIssues);

    if (quiet.failures.length > 0) {
      problems.push(
        `[${label}] Quiet round reported failure: ${quiet.failures.map(String).join("; ")}`,
      );
    }
    if (loss.failures.length > 0) {
      problems.push(
        `[${label}] Losing round reported failure: ${loss.failures.map(String).join("; ")}`,
      );
    }
    if (quiet.lifecycle !== "idle" || quiet.idleAtMs === undefined) {
      problems.push(
        `[${label}] Quiet round never finished (lifecycle: ${JSON.stringify(quiet.lifecycle)}).`,
      );
      continue;
    }
    if (loss.lifecycle !== "idle" || loss.idleAtMs === undefined) {
      problems.push(
        `[${label}] Losing round never finished (lifecycle: ${JSON.stringify(loss.lifecycle)}).`,
      );
      continue;
    }

    const expectedWin = toMinorUnits(round.total, bet, round.wager) ?? "0";
    if (quiet.settledWin !== expectedWin || quiet.shownWin !== expectedWin) {
      problems.push(
        `[${label}] Expected win ${expectedWin}, got settled=${JSON.stringify(quiet.settledWin)} shown=${JSON.stringify(quiet.shownWin)}.`,
      );
    }
    if (quiet.shownBalance !== quiet.settledBalance) {
      problems.push(
        `[${label}] Balance mismatch: shown=${JSON.stringify(quiet.shownBalance)} settled=${JSON.stringify(quiet.settledBalance)}.`,
      );
    }

    // Timing check (B.6): 600 ms for 1 line, capped at 1,200 ms, next spin free within 1 frame.
    const winEval = round.events.find(
      (e) => e.payload.kind === "win-rules-evaluated",
    );
    const acceptedLines =
      winEval && winEval.payload.kind === "win-rules-evaluated"
        ? winEval.payload.candidates.filter((c) => c.disposition === "accepted")
            .length
        : 1;
    if (!isLoss && parts.highlightElements.size > 0) {
      const expectedMs = Math.min(
        Math.max(1, acceptedLines) * parts.highlightTime,
        parts.highlightMaxTime,
      );
      if (
        quiet.idleAtMs < expectedMs - 16 ||
        quiet.idleAtMs > expectedMs + 32
      ) {
        problems.push(
          `[${label}] Quiet round duration ${quiet.idleAtMs} ms outside expected ${expectedMs} ms (±1 frame).`,
        );
      }
    }

    const foundIssues = new Set<string>();
    const lossButtonOpacities = new Map<string, Set<number>>();
    for (const [key, set] of loss.buttonOpacities) {
      lossButtonOpacities.set(key, new Set(set));
    }
    for (const step of loss.steps) {
      for (const key of parts.buttonElements) {
        const pose = step.snapshot.poses.get(key);
        if (!pose) continue;
        let allowed = lossButtonOpacities.get(key);
        if (!allowed) {
          allowed = new Set();
          lossButtonOpacities.set(key, allowed);
        }
        allowed.add(pose.opacity);
      }
    }

    let sawPlainBox = false;
    const winValuesSeen = new Set<string>();
    const stepCount = Math.max(quiet.steps.length, loss.steps.length);

    for (let i = 0; i < stepCount; i++) {
      const q = quiet.steps[Math.min(i, quiet.steps.length - 1)]!;
      const l = loss.steps[Math.min(i, loss.steps.length - 1)]!;

      // 1. Clips (both directions, with subject and cell)
      if (i < quiet.steps.length || i < loss.steps.length) {
        const qClips = i < quiet.steps.length ? quiet.steps[i]!.clips : [];
        const lClips = i < loss.steps.length ? loss.steps[i]!.clips : [];
        const { onlyA, onlyB } = diffMultiset(qClips, lClips);
        for (const c of onlyA)
          foundIssues.add(`[${label}] Clip in quiet only: ${c}`);
        for (const c of onlyB)
          foundIssues.add(`[${label}] Clip in loss only: ${c}`);

        // 2. Sounds (both directions)
        const qSounds = i < quiet.steps.length ? quiet.steps[i]!.sounds : [];
        const lSounds = i < loss.steps.length ? loss.steps[i]!.sounds : [];
        const sDiff = diffMultiset(qSounds, lSounds);
        for (const s of sDiff.onlyA)
          foundIssues.add(`[${label}] Sound in quiet only: ${s}`);
        for (const s of sDiff.onlyB)
          foundIssues.add(`[${label}] Sound in loss only: ${s}`);
      }

      // 3. Looks (both directions, read live from stage)
      for (const sceneId of game.stage) {
        const qLook = q.snapshot.looks.get(sceneId) ?? null;
        const lLook = l.snapshot.looks.get(sceneId) ?? null;
        if (qLook !== lLook) {
          foundIssues.add(
            `[${label}] Look differed on ${sceneId}: quiet=${qLook ?? "rest"} loss=${lLook ?? "rest"}`,
          );
        }
      }

      // 4. Lifted symbols (both directions)
      const liftDiff = diffMultiset(q.snapshot.lifted, l.snapshot.lifted);
      for (const cell of liftDiff.onlyA) {
        foundIssues.add(`[${label}] Lifted symbol in quiet only: ${cell}`);
      }
      for (const cell of liftDiff.onlyB) {
        foundIssues.add(`[${label}] Lifted symbol in loss only: ${cell}`);
      }

      // 5. Element poses (including strict button opacity check)
      for (const [key, qPose] of q.snapshot.poses) {
        const lPose = l.snapshot.poses.get(key);
        if (!lPose) continue;
        const isButton = parts.buttonElements.has(key);
        const opacityWrong = isButton
          ? !(lossButtonOpacities.get(key)?.has(qPose.opacity) ?? false) ||
            (q.lifecycle === "idle" &&
              l.lifecycle === "idle" &&
              qPose.opacity !== lPose.opacity)
          : qPose.opacity !== lPose.opacity;
        if (
          qPose.x !== lPose.x ||
          qPose.y !== lPose.y ||
          qPose.visible !== lPose.visible ||
          opacityWrong
        ) {
          foundIssues.add(`[${label}] Piece changed: ${key}`);
        }
      }

      // 6. Shapes (deep comparison in both directions)
      const allShapeKeys = new Set([
        ...q.snapshot.shapes.keys(),
        ...l.snapshot.shapes.keys(),
      ]);
      for (const key of allShapeKeys) {
        const qShapes = q.snapshot.shapes.get(key) ?? [];
        const lShapes = l.snapshot.shapes.get(key) ?? [];
        if (sameJson(qShapes as unknown as Json, lShapes as unknown as Json)) {
          continue;
        }
        if (parts.highlightElements.has(key)) {
          for (const ls of lShapes) {
            if (
              !qShapes.some((qs) =>
                sameJson(qs as unknown as Json, ls as unknown as Json),
              )
            ) {
              foundIssues.add(`[${label}] Loss shape missing on ${key}`);
            }
          }
          for (const qs of qShapes) {
            if (
              lShapes.some((ls) =>
                sameJson(qs as unknown as Json, ls as unknown as Json),
              )
            ) {
              continue;
            }
            const fault = plainBoxFault(qs);
            if (fault) {
              foundIssues.add(`[${label}] Non-plain box on ${key}: ${fault}`);
            } else {
              sawPlainBox = true;
            }
          }
        } else {
          foundIssues.add(`[${label}] Drawing changed on ${key}`);
        }
      }

      // 7. Texts (both directions; only resolved balance/win readouts may differ)
      const allTextKeys = new Set([
        ...q.snapshot.texts.keys(),
        ...l.snapshot.texts.keys(),
      ]);
      for (const key of allTextKeys) {
        const qText = q.snapshot.texts.get(key);
        const lText = l.snapshot.texts.get(key);
        if (parts.balanceReadoutElements.has(key)) {
          if ((qText?.scale ?? 1) !== (lText?.scale ?? 1)) {
            foundIssues.add(`[${label}] Balance readout scaled on ${key}`);
          }
          continue;
        }
        if (parts.winReadoutElements.has(key)) {
          if (qText && qText.text !== "") winValuesSeen.add(qText.text);
          if ((qText?.scale ?? 1) !== (lText?.scale ?? 1)) {
            foundIssues.add(`[${label}] Win readout scaled on ${key}`);
          }
          continue;
        }
        if (
          (qText?.text ?? "") !== (lText?.text ?? "") ||
          (qText?.scale ?? 1) !== (lText?.scale ?? 1)
        ) {
          foundIssues.add(`[${label}] Text changed on ${key}`);
        }
      }
    }

    if (winValuesSeen.size > 1) {
      foundIssues.add(
        `[${label}] Win amount counted up through intermediate values: ${[...winValuesSeen].join(", ")}`,
      );
    }
    if (!isLoss && !sawPlainBox) {
      foundIssues.add(`[${label}] No plain win box was shown.`);
    }
    if (!isLoss && !winValuesSeen.has(quiet.formattedWin)) {
      foundIssues.add(
        `[${label}] Win amount ${quiet.formattedWin} was never shown.`,
      );
    }
    if (isLoss && sawPlainBox) {
      foundIssues.add(`[${label}] Leftover box shown on losing round.`);
    }
    if (isLoss && winValuesSeen.size > 0) {
      foundIssues.add(
        `[${label}] Leftover win amount shown on losing round: ${[...winValuesSeen].join(", ")}`,
      );
    }

    problems.push(...foundIssues);
  }

  return problems;
}
