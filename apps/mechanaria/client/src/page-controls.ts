/**
 * Puts the shared interface over a game whose page asks for `controls`. It reads the
 * model, and asks for a spin or a bet as the game's own buttons would.
 */
import type { ModelReader, Running } from "mechanaria-engine-core/contract";
import type { PageInfo } from "mechanaria-engine-core/document";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import type { SoundBank } from "mechanaria-engine-core/systems/frontend/audio";
import type { PageAudio } from "mechanaria-engine-frontend/systems/audio";
import type { PageInput } from "mechanaria-engine-frontend/systems/input";
import {
  mountControls,
  type Channel,
  type Controls,
  type Mixer,
} from "./page-controls-view.ts";
import "./page-controls.css";
import fontLicence from "./page-controls-outfit-licence.txt?url&no-inline";
import { createPageResult, pageMoney, type Targets } from "./page-readout.ts";

const SOUND_KEY = "mechanaria-sound";
const CHANNELS: readonly Channel[] = ["effect", "ambience", "music"];

type Levels = ReturnType<Mixer["read"]>;
/** How loud each kind of sound starts, for every game. */
const startLevels: Levels = {
  sound: true,
  effect: 100,
  ambience: 10,
  music: 20,
};

/**
 * What a level started at while every level was kept, set or not. Such a value may be
 * nothing that the player chose, so it does not hide today's start.
 */
const formerStart: Partial<Record<Channel, number>> = {
  ambience: 20,
  music: 0,
};

/** What is kept: whether there is sound, and the levels that the player set. */
type Chosen = { readonly sound: boolean } & Partial<Record<Channel, number>>;

interface Storage {
  readonly getItem: (key: string) => string | null;
  readonly setItem: (key: string, value: string) => void;
}

function readChosen(storage: Storage): Chosen {
  const none = { sound: true };
  const kept = storage.getItem(SOUND_KEY);
  if (kept === null) return none;
  let json: unknown;
  try {
    json = JSON.parse(kept);
  } catch (error) {
    console.warn("The kept sound settings are not JSON:", error);
    return none;
  }
  if (typeof json !== "object" || json === null) return none;
  const all = Reflect.get(json, "chosenOnly") !== true;
  const chosen: { sound: boolean } & Partial<Record<Channel, number>> = {
    sound: Reflect.get(json, "sound") !== false,
  };
  for (const channel of CHANNELS) {
    const value: unknown = Reflect.get(json, channel);
    if (
      typeof value === "number" &&
      value >= 0 &&
      value <= 100 &&
      !(all && value === formerStart[channel])
    ) {
      chosen[channel] = value;
    }
  }
  return chosen;
}

/** The sound of the page. Absent for a game without sounds. */
function createMixer(
  bank: SoundBank,
  audio: Pick<PageAudio, "level">,
  storage: Storage,
): Mixer | undefined {
  const kinds = new Set(Object.values(bank).map(({ kind }) => kind));
  const channels = CHANNELS.filter((channel) => kinds.has(channel));
  if (channels.length === 0) return undefined;
  let chosen = readChosen(storage);
  let levels: Levels = { ...startLevels, ...chosen };
  const apply = () => {
    const { sound, effect, ambience, music } = levels;
    const share = sound ? 1 / 100 : 0;
    audio.level({
      effect: effect * share,
      ambience: ambience * share,
      music: music * share,
    });
  };
  const keep = (next: Chosen) => {
    chosen = next;
    levels = { ...startLevels, ...chosen };
    apply();
    storage.setItem(SOUND_KEY, JSON.stringify({ ...chosen, chosenOnly: true }));
  };
  apply();
  return {
    channels,
    read: () => levels,
    toggle: () => keep({ ...chosen, sound: !levels.sound }),
    set: (channel, percent) => keep({ ...chosen, [channel]: percent }),
  };
}

export interface PageControlsOptions {
  readonly page: Document;
  readonly canvas: HTMLCanvasElement;
  readonly title: string;
  /** The menu's rules come from it. */
  readonly info?: PageInfo;
  readonly note?: string;
  readonly model: ModelReader;
  readonly input: Pick<PageInput, "triggerSpin" | "chooseBet">;
  readonly network: Running;
  readonly targets: Targets;
  readonly audio: Pick<PageAudio, "level" | "system">;
  readonly sounds: SoundBank;
  /** The sound that Spin plays, once for each spin that it asks for. */
  readonly spinSound?: string;
  readonly clock: Clock;
  readonly storage: Storage;
  /** Starts a demo over. Absent where a server owns the balance. */
  readonly startOver?: () => void;
  /** Shown, and nothing can be pressed: a check plays the rounds. */
  readonly locked?: boolean;
}

export type PageControls = Pick<
  Controls,
  "show" | "closePanel" | "extras" | "stop"
>;

export function startPageControls({
  page,
  canvas,
  title,
  info,
  note,
  model,
  input,
  network,
  targets,
  audio,
  sounds,
  spinSound,
  clock,
  storage,
  startOver,
  locked = false,
}: PageControlsOptions): PageControls {
  const result = createPageResult(model, targets);
  page.documentElement.dataset["fontLicence"] = fontLicence;

  const text = (field: string) => model.read(field) as string;
  const amount = (field: string) => Number(text(field));
  const levels = () => model.read("rules.betLevels") as readonly string[];
  const lifecycle = () => text("lifecycle");

  // The reels of the game, or none: then Spin only dims.
  const reels = Object.values(targets).filter(({ offer }) =>
    Object.hasOwn(offer.reads, "canStopSoon"),
  );

  let roundId = 0;
  let disconnected = false;
  /** The balance as it is while the answer for a bet of this page is still to come. */
  let bet: { readonly roundId: number; readonly balance: number } | undefined;

  const read = () => {
    const now = lifecycle();
    const { shownWin, word, settled } = result();
    const phase =
      now === "waiting"
        ? ("spinning" as const)
        : now === "presenting"
          ? shownWin > 0
            ? ("win" as const)
            : ("spinning" as const)
          : ("idle" as const);
    return {
      ready: now !== "loading" && !locked,
      phase,
      roundId,
      // The bet leaves the balance as soon as it is accepted. While the connection is
      // lost, nothing says that it was.
      balance:
        now === "waiting" && !disconnected && bet?.roundId === roundId
          ? bet.balance
          : amount("shown.balance"),
      bet: amount("chosen.bet"),
      bets: levels().map(Number),
      shownWin,
      word,
      settled,
      disconnected,
      awaiting: now === "waiting",
      quickStop: model.read("rules.quickStop") === true,
      canStopSoon: reels.some(
        ({ running }) => running.read("canStopSoon") === true,
      ),
      landsIn: Math.max(
        -1,
        ...reels.map(({ running }) => Number(running.read("landsIn"))),
      ),
      autoAllowed: model.read("rules.autoplay") === true,
    };
  };

  const mixer = createMixer(sounds, audio, storage);
  const press =
    spinSound === undefined
      ? undefined
      : audio.system.sound({ sound: spinSound });
  const view = mountControls({
    page,
    canvas,
    title: info?.title ?? title,
    rules: [
      ...(info?.summary ? [info.summary] : []),
      ...(info?.points ?? []),
      ...(note ? [note] : []),
    ],
    read,
    spin() {
      const balance = amount("shown.balance") - amount("chosen.bet");
      const wasIdle = lifecycle() === "idle";
      input.triggerSpin();
      if (lifecycle() === "idle") return false;
      if (wasIdle) press?.play();
      bet = { roundId, balance };
      return true;
    },
    // The same ask, which the game takes for a skip while it shows a round.
    skip: input.triggerSpin,
    stopReels() {
      for (const { running } of reels) void running.call("stopSoon");
    },
    chooseBet(bet) {
      const level = levels().find((one) => Number(one) === bet);
      if (level !== undefined && lifecycle() === "idle") input.chooseBet(level);
    },
    money: pageMoney(model),
    ...(mixer && { mixer }),
    ...(startOver && { reset: startOver }),
    now: () => clock.now(),
  });

  // A frame is followed only while something moves. At rest, changes say so themselves.
  let stopFrames: (() => void) | undefined;
  const follow = () => {
    view.sync();
    const moves = lifecycle() !== "idle" || view.isBusy();
    if (moves) {
      stopFrames ??= clock.eachFrame(follow);
    } else {
      stopFrames?.();
      stopFrames = undefined;
    }
  };

  let before = lifecycle();
  const unsubscribe = [
    model.subscribe(["lifecycle"], () => {
      const now = lifecycle();
      if (now === "waiting") roundId += 1;
      // Refused, voided or given up: no round was shown.
      if (before === "waiting" && now === "idle") view.roundFailed();
      before = now;
      follow();
    }),
    model.subscribe(
      [
        "shown.balance",
        "chosen.bet",
        "rules.betLevels",
        "rules.autoplay",
        "rules.quickStop",
      ],
      follow,
    ),
    network.listen((event) => {
      if (event === "disconnected") disconnected = true;
      else if (event === "reconnected") disconnected = false;
      else if (event === "refused" || event === "voided") view.endAuto();
      follow();
    }),
  ];

  return {
    show() {
      view.show();
      follow();
    },
    closePanel: view.closePanel,
    extras: view.extras,
    stop() {
      stopFrames?.();
      for (const end of unsubscribe) end();
      view.stop();
      delete page.documentElement.dataset["fontLicence"];
    },
  };
}
