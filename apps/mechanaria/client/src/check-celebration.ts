import { mustPass, type Data } from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { formatMoney } from "mechanaria-engine-core/money";
import { buildGraph } from "mechanaria-engine-core/graph";
import type { MathFacts } from "mechanaria-engine-core/math";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAssets } from "mechanaria-engine-core/systems/frontend/assets";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInInput } from "mechanaria-engine-core/systems/frontend/input";
import {
  createStandInStage,
  type Pose,
  type Shape,
  type StandInStage,
} from "mechanaria-engine-core/systems/frontend/stage";
import { createEngine } from "mechanaria-engine-core/walk";
import {
  checkRecordedRound,
  toMinorUnits,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { restBoxes, type Scene } from "mechanaria-engine-frontend/scene";
import { createNetwork } from "mechanaria-engine-frontend/systems/network";
import { scenesOf } from "./game-parts.ts";
import { registry } from "./registry.ts";

export interface CelebrationCheckInput {
  readonly game: Game;
  readonly scene: Scene;
  readonly facts: MathFacts;
  readonly rounds: ReadonlyMap<string, RecordedRound>;
}

const settle = async () => {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
};

const spinButtonFor = (game: Game) => {
  const hud = game.frontend.children["hud"];
  const refs =
    hud && "references" in hud
      ? (hud.references as Readonly<Record<string, unknown>>)
      : undefined;
  const ref = refs?.["spinButton.root"];
  if (
    ref &&
    typeof ref === "object" &&
    "scene" in ref &&
    "element" in ref &&
    typeof ref.scene === "string" &&
    typeof ref.element === "string"
  ) {
    return {
      scene: ref.scene,
      element: ref.element,
    };
  }
  return { scene: game.stage[0] ?? "pocket-table", element: "spin-button" };
};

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

function answeredWinRules(game: Game): string[] {
  const found = new Set<string>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const record = node as Record<string, unknown>;
    if (
      record["is"] === "equal" &&
      record["left"] &&
      typeof record["left"] === "object" &&
      (record["left"] as Record<string, unknown>)["from"] === "win.ruleId" &&
      record["right"] &&
      typeof record["right"] === "object" &&
      typeof (record["right"] as Record<string, unknown>)["value"] === "string"
    ) {
      found.add(
        (record["right"] as Record<string, unknown>)["value"] as string,
      );
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(game.frontend.orchestrations);
  return [...found];
}

function makeLossFrom(base: RecordedRound): RecordedRound {
  const events: RecordedRound["events"][number][] = [];
  let sequence = 0;
  for (const event of base.events) {
    if (event.payload.kind === "award-applied") continue;
    if (event.payload.kind === "win-rules-evaluated") {
      events.push({
        ...event,
        sequence: sequence++,
        delta: "0",
        runningTotal: "0",
        payload: { kind: "win-rules-evaluated", candidates: [] },
      });
      continue;
    }
    events.push({
      ...event,
      sequence: sequence++,
      delta: "0",
      runningTotal: "0",
    });
  }
  return mustPass(
    "Loss round",
    checkRecordedRound({
      ...base,
      total: "0",
      events,
    }),
  );
}

function scaleRound(
  base: RecordedRound,
  targetTotal: bigint,
  bet: bigint,
  overrideRuleId?: string,
): RecordedRound {
  const target = String(targetTotal);
  const oldTotal = BigInt(base.total);
  const wager = BigInt(base.wager);
  const unit = wager % bet === 0n ? wager / bet : 1n;
  const quantize = (value: bigint) => (value / unit) * unit;
  const events = base.events.map((event) => {
    if (event.payload.kind === "win-rules-evaluated") {
      const candidates = event.payload.candidates.map((c) => ({ ...c }));
      const accepted = candidates.filter((c) => c.disposition === "accepted");
      let allocated = 0n;
      accepted.forEach((candidate, index) => {
        const share =
          index === accepted.length - 1
            ? targetTotal - allocated
            : oldTotal > 0n
              ? quantize((BigInt(candidate.amount) * targetTotal) / oldTotal)
              : 0n;
        allocated += share;
        candidate.amount = String(share);
        candidate.base = String(share);
        if (overrideRuleId) candidate.ruleId = overrideRuleId;
      });
      return {
        ...event,
        payload: { ...event.payload, candidates },
      };
    }
    return event;
  });

  const awardIndices = events
    .map((e, i) => (e.payload.kind === "award-applied" ? i : -1))
    .filter((i) => i >= 0);

  let running = 0n;
  const updatedEvents = events.map((event, index) => {
    if (event.payload.kind === "award-applied") {
      const isLast = index === awardIndices[awardIndices.length - 1];
      const delta = isLast
        ? targetTotal - running
        : oldTotal > 0n
          ? quantize((BigInt(event.delta) * targetTotal) / oldTotal)
          : 0n;
      running += delta;
      const deltaStr = String(delta);
      return {
        ...event,
        delta: deltaStr,
        runningTotal: String(running),
        payload: {
          ...event.payload,
          requested: deltaStr,
        },
      };
    }
    if (
      awardIndices.length > 0 &&
      index > awardIndices[awardIndices.length - 1]!
    ) {
      return { ...event, runningTotal: target };
    }
    return event;
  });

  return mustPass(
    "Scaled round",
    checkRecordedRound({
      ...base,
      total: target,
      events: updatedEvents,
    }),
  );
}

interface Snapshot {
  readonly poses: ReadonlyMap<string, Pose>;
  readonly texts: ReadonlyMap<string, { text: string; scale: number }>;
  readonly shapes: ReadonlyMap<string, readonly Shape[]>;
}

function captureSnapshot(
  stage: StandInStage,
  elementsByScene: ReadonlyMap<string, readonly string[]>,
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
      const textParts: string[] = [];
      let scale = 1;
      const shapeList: Shape[] = [];
      for (const item of attached) {
        if ("text" in item) {
          textParts.push(item.text);
          scale = item.scale ?? 1;
        } else if ("shapes" in item) {
          shapeList.push(...item.shapes);
        }
      }
      if (textParts.length > 0 || attached.some((a) => "text" in a)) {
        texts.set(key, { text: textParts.join(""), scale });
      }
      if (shapeList.length > 0) {
        shapes.set(key, shapeList);
      }
    }
  }
  return { poses, texts, shapes };
}

function isPlainBoxShape(shape: Shape): boolean {
  return shape.shape === "rectangle" && shape.fill === undefined;
}

function elementVisible(elements: Scene["elements"], id: string): boolean {
  for (const el of elements) {
    if (el.id === id) return el.placement.visible;
    if (el.children.length > 0) {
      const found = findElement(el.children, id);
      if (found) return found.placement.visible;
    }
  }
  return true;
}

function findElement(
  elements: Scene["elements"],
  id: string,
): Scene["elements"][number] | undefined {
  for (const el of elements) {
    if (el.id === id) return el;
    if (el.children.length > 0) {
      const nested = findElement(el.children, id);
      if (nested) return nested;
    }
  }
  return undefined;
}

async function runSingleRound(
  game: Game,
  scenes: Readonly<Record<string, Scene>>,
  round: RecordedRound,
) {
  const clock = createStandInClock();
  const failures: unknown[] = [];
  const report = (failure: unknown) => failures.push(failure);
  const elementsByScene = new Map(
    Object.entries(scenes).map(([id, s]) => [
      id,
      [...restBoxes(s)].map(([name]) => name),
    ]),
  );
  const stage = createStandInStage(
    clock.system,
    Object.fromEntries(
      Object.entries(scenes).map(([id, s]) => {
        const boxes = [...restBoxes(s)];
        const { opening, columns, rows } = s.grid;
        return [
          id,
          {
            elements: Object.fromEntries(
              boxes.map(([name, { own }]) => [
                name,
                { ...own, visible: elementVisible(s.elements, name) },
              ]),
            ),
            reels: {
              element: "reel-cells",
              opening,
              columns,
              rows,
              symbols: [...s.symbols.keys()],
            },
            ...(s.clips && { clips: s.clips }),
          },
        ];
      }),
    ),
    game.stage,
  );
  const input = createStandInInput();
  const audio = createStandInAudio(clock.system, game.sounds, {
    scenes: game.scenes,
    stage,
  });
  const looksCalled: string[] = [];
  let currentLook = "rest";
  const stageProxy = {
    ...stage,
    running: {
      ...stage.running,
      call(trigger: string, data?: Data) {
        if (trigger === "setLook") {
          const nextLook =
            typeof data?.["look"] === "string" ? data["look"] : "rest";
          if (nextLook !== currentLook) {
            currentLook = nextLook;
            looksCalled.push(nextLook);
          }
        }
        return stage.running.call(trigger, data);
      },
    },
  };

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

  const network = createNetwork({
    clock: clock.system,
    storage: () => ({
      getItem: () => null,
      setItem: () => {},
    }),
    report,
    post: (path, message) => {
      if (path === "/api/session") return Promise.resolve(session);
      const req = message as Readonly<Record<string, unknown>>;
      const requestId =
        typeof req["requestId"] === "string" ? req["requestId"] : "";
      const actualBet =
        typeof req["bet"] === "string" ? req["bet"] : defaultBet;
      const actualWin =
        toMinorUnits(round.total, actualBet, round.wager) ?? "0";
      const actualBalance = String(
        100_000n - BigInt(actualBet) + BigInt(actualWin),
      );
      return Promise.resolve({
        outcome: "settled",
        requestId,
        bet: actualBet,
        balance: actualBalance,
        round,
      });
    },
  });

  const graph = mustPass(
    "The graph",
    buildGraph({
      game,
      side: "frontend",
      libraries: registry,
      systems: [
        clock,
        stageProxy,
        audio,
        input,
        network,
        createStandInAssets({}),
      ],
      engineFields,
      scenes,
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clock.system, report });
  network.start(engine);
  const read = (field: string) => graph.model.reader.read(field);
  for (let i = 0; i < 100 && read("lifecycle") !== "idle"; i++) {
    await settle();
    clock.advance(16);
  }

  const spinButton = spinButtonFor(game);
  input.press(spinButton);
  for (let i = 0; i < 200 && read("lifecycle") !== "presenting"; i++) {
    await settle();
    clock.advance(16);
  }

  // Wait until reels rest (right before win-rules-evaluated starts).
  const winEvalIndex = round.events.findIndex(
    (e) => e.payload.kind === "win-rules-evaluated",
  );
  const clipStartIdx = stage.playedClips.length;
  const soundStartIdx = audio.started().length;
  const lookStartIdx = looksCalled.length;

  for (let i = 0; i < 500; i++) {
    await settle();
    if ((read("round.cursor") as number) >= winEvalIndex) break;
    clock.advance(16);
  }

  const steps: {
    readonly atMs: number;
    readonly snapshot: Snapshot;
    readonly clips: readonly { clip: string; element?: string }[];
    readonly sounds: readonly string[];
    readonly looks: readonly string[];
  }[] = [];

  let idleAt: number | undefined;
  let lastClip = clipStartIdx;
  let lastSound = soundStartIdx;
  let lastLook = lookStartIdx;
  const startClock = clock.system.now();

  for (let elapsed = 0; elapsed <= 30_000; elapsed += 16) {
    await settle();
    const lifecycle = read("lifecycle");
    if (lifecycle === "idle" && idleAt === undefined) {
      idleAt = elapsed;
    }
    const clips = stage.playedClips.slice(lastClip).map((c) => ({
      clip: c.clip,
    }));
    lastClip = stage.playedClips.length;
    const sounds = audio.started().slice(lastSound);
    lastSound = audio.started().length;
    const looks = looksCalled.slice(lastLook);
    lastLook = looksCalled.length;

    steps.push({
      atMs: clock.system.now() - startClock,
      snapshot: captureSnapshot(stage, elementsByScene),
      clips,
      sounds,
      looks,
    });

    if (idleAt !== undefined && elapsed - idleAt >= 2000) break;
    clock.advance(16);
  }

  return {
    steps,
    failures,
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
}: CelebrationCheckInput): Promise<string[]> {
  const problems: string[] = [];
  const scenes = scenesOf({ scene });
  const allRounds = [...rounds.values()];
  const baseWin = allRounds.find(
    (r) =>
      r.total !== "0" &&
      r.events.some((e) => e.payload.kind === "award-applied"),
  );
  if (!baseWin) {
    return ["The game has no recorded winning round to test."];
  }

  const betLevels = betLevelsOf(game);
  const bet = betLevels[0] ?? "100";
  const betNum = BigInt(bet);
  const wager = BigInt(baseWin.wager);
  const cases: { label: string; round: RecordedRound }[] = [
    { label: "exact-bet", round: scaleRound(baseWin, wager, betNum) },
    { label: "half-bet", round: scaleRound(baseWin, wager / 2n, betNum) },
  ];

  for (const ruleId of answeredWinRules(game)) {
    const recorded =
      allRounds.find(
        (r) =>
          r.total !== "0" &&
          r.events.some(
            (e) =>
              e.payload.kind === "win-rules-evaluated" &&
              e.payload.candidates.some(
                (c) => c.disposition === "accepted" && c.ruleId === ruleId,
              ),
          ),
      ) ?? baseWin;
    cases.push(
      {
        label: `${ruleId} exact-bet`,
        round: scaleRound(recorded, wager, betNum, ruleId),
      },
      {
        label: `${ruleId} half-bet`,
        round: scaleRound(recorded, wager / 2n, betNum, ruleId),
      },
    );
  }

  for (const { label, round } of cases) {
    const lossRound = makeLossFrom(round);
    const [quiet, loss] = await Promise.all([
      runSingleRound(game, scenes, round),
      runSingleRound(game, scenes, lossRound),
    ]);

    if (quiet.lifecycle !== "idle") {
      problems.push(
        `[${label}] The round never finished (lifecycle: ${JSON.stringify(quiet.lifecycle)}, failures: ${quiet.failures.map(String).join("; ")}).`,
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

    const foundIssues = new Set<string>();
    let sawPlainBox = false;
    const winValuesSeen = new Set<string>();
    const stepCount = Math.min(quiet.steps.length, loss.steps.length);

    for (let i = 0; i < stepCount; i++) {
      const q = quiet.steps[i]!;
      const l = loss.steps[i]!;

      // 1. Clips
      const lossClipCounts = new Map<string, number>();
      for (const c of l.clips) {
        const k = `${c.clip}${c.element ? `(${c.element})` : ""}`;
        lossClipCounts.set(k, (lossClipCounts.get(k) ?? 0) + 1);
      }
      for (const c of q.clips) {
        const k = `${c.clip}${c.element ? `(${c.element})` : ""}`;
        const count = lossClipCounts.get(k) ?? 0;
        if (count > 0) {
          lossClipCounts.set(k, count - 1);
        } else {
          foundIssues.add(`[${label}] Clip started: ${k}`);
        }
      }

      // 2. Sounds
      const lossSoundCounts = new Map<string, number>();
      for (const s of l.sounds) {
        lossSoundCounts.set(s, (lossSoundCounts.get(s) ?? 0) + 1);
      }
      for (const s of q.sounds) {
        const count = lossSoundCounts.get(s) ?? 0;
        if (count > 0) {
          lossSoundCounts.set(s, count - 1);
        } else {
          foundIssues.add(`[${label}] Sound played: ${s}`);
        }
      }

      // 3. Looks
      for (const look of q.looks) {
        if (!l.looks.includes(look)) {
          foundIssues.add(`[${label}] Look changed: ${look}`);
        }
      }

      // 4. Element poses (place, visibility, opacity)
      for (const [key, qPose] of q.snapshot.poses) {
        const lPose = l.snapshot.poses.get(key);
        if (!lPose) continue;
        const isHudControl =
          key.includes(".spin-button") ||
          key.includes(".bet-minus") ||
          key.includes(".bet-plus");
        if (
          qPose.x !== lPose.x ||
          qPose.y !== lPose.y ||
          qPose.visible !== lPose.visible ||
          (!isHudControl && qPose.opacity !== lPose.opacity)
        ) {
          foundIssues.add(`[${label}] Piece changed: ${key}`);
        }
      }

      // 5. Shapes (only plain box on win-outlines allowed)
      for (const [key, qShapes] of q.snapshot.shapes) {
        const lShapes = l.snapshot.shapes.get(key) ?? [];
        if (qShapes.length > 0 && lShapes.length === 0) {
          if (key.endsWith(".win-outlines")) {
            for (const s of qShapes) {
              if (isPlainBoxShape(s)) {
                sawPlainBox = true;
              } else {
                foundIssues.add(
                  `[${label}] Non-plain box shape on ${key}: ${s.shape}`,
                );
              }
            }
          } else {
            foundIssues.add(`[${label}] Shapes drawn on ${key}`);
          }
        }
      }

      // 6. Texts (balance-value allowed; win-value allowed only in 1 step at scale 1)
      for (const [key, qText] of q.snapshot.texts) {
        if (key.endsWith(".balance-value")) continue;
        if (key.endsWith(".win-value")) {
          if (qText.text !== "") {
            winValuesSeen.add(qText.text);
          }
          if (qText.scale !== 1) {
            foundIssues.add(`[${label}] Win readout scaled on ${key}`);
          }
          continue;
        }
        const lText = l.snapshot.texts.get(key);
        if (
          !lText ||
          lText.text !== qText.text ||
          lText.scale !== qText.scale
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
    if (!sawPlainBox) {
      foundIssues.add(`[${label}] No plain win box was shown.`);
    }
    if (!winValuesSeen.has(quiet.formattedWin)) {
      foundIssues.add(
        `[${label}] Win amount ${quiet.formattedWin} was never shown.`,
      );
    }

    problems.push(...foundIssues);
  }

  return problems;
}
