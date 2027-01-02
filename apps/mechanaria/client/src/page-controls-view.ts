/**
 * The shared interface over a game: balance, bet, win, Spin, Auto, sound, full screen and
 * the menu. It shows what its host reads to it and asks its host for a spin or a bet. It
 * computes no money and keeps no timer of the game. The one time it keeps is the shortest
 * from one bet to the next.
 */
import { ROUND_MS } from "./page-controls-check.ts";
import { createSpinGesture } from "./page-controls-gesture.ts";
import { fromPointer, giveKeysBack } from "./page-keys.ts";
import { resultWord, type Payout, type Word } from "./page-readout.ts";

/** A payout as the words describe it, in whole hundredths. */
export interface ControlsState {
  readonly ready: boolean;
  /** `win` covers the count-up. */
  readonly phase: "idle" | "spinning" | "win";
  /** A new number for each round. */
  readonly roundId: number;
  /** All money is in whole hundredths. */
  readonly balance: number;
  readonly bet: number;
  readonly bets: readonly number[];
  /** What the player sees now. */
  readonly shownWin: number;
  /** The word beside the amount that is shown, also while it fades away. */
  readonly word: Word;
  /** The payout of the last round, for its announcement. */
  readonly settled: Payout;
  readonly disconnected: boolean;
  /** Whether the round's answer is still to come. */
  readonly awaiting: boolean;
  /** Whether the rules let the player stop the reels. */
  readonly quickStop: boolean;
  /** Whether a stop would bring a reel in sooner. */
  readonly canStopSoon: boolean;
  /** Milliseconds until the last reel lands, as planned now. -1 while no reel spins. */
  readonly landsIn: number;
  /** Whether the rules allow Auto. */
  readonly autoAllowed: boolean;
}

export type Channel = "effect" | "ambience" | "music";

export interface Mixer {
  /** The kinds of sound that the game has. */
  readonly channels: readonly Channel[];
  readonly read: () => { readonly sound: boolean } & Readonly<
    Record<Channel, number>
  >;
  readonly toggle: () => void;
  readonly set: (channel: Channel, percent: number) => void;
}

export interface ControlsOptions {
  readonly page: Document;
  readonly canvas: HTMLCanvasElement;
  readonly title: string;
  readonly rules: readonly string[];
  readonly read: () => ControlsState;
  /** Asks for a round. True when one is on its way, which `read` then shows. */
  readonly spin: () => boolean;
  /** Ends the round on screen now. */
  readonly skip: () => void;
  /** Lets the reels land as soon as they can. */
  readonly stopReels: () => void;
  readonly chooseBet: (bet: number) => void;
  /** An amount in whole hundredths as the player reads it. */
  readonly money: (hundredths: number) => string;
  readonly mixer?: Mixer;
  /** Gives a demo its first balance again. Absent where a server owns the balance. */
  readonly reset?: () => void;
  readonly now: () => number;
}

export interface Controls {
  /** Draws what changed, and starts the round of Auto that is due. */
  readonly sync: () => void;
  /** Whether something goes on that `sync` has to follow without being told. */
  readonly isBusy: () => boolean;
  /** Ends Auto. A round under way finishes. */
  readonly endAuto: () => void;
  /** No round came: Auto ends, and no result is announced. */
  readonly roundFailed: () => void;
  readonly show: () => void;
  readonly closePanel: () => void;
  /** What the menu shows below its own rows. */
  readonly extras: HTMLDivElement;
  readonly stop: () => void;
}

/** The engine holds every round ROUND_MS at least. Auto leaves a little more. */
const AUTO_ROUND_MS = 2800;
/** The half-turn that answers a press. */
const TURN_MS = 260;
/** The length of the ring's circle, of radius 47. */
const RING_LENGTH = 295.3;
/** How long a sheet takes to leave. */
const CLOSE_MS = 170;
const AUTO_ROUNDS = [3, 5, 10, 20];
const LOSS_LIMITS = [1, 2, 3, 5, 10];
/** A choice of its own for both lists of Auto, never a large number. */
const UNLIMITED = "unlimited";
const AUTO_WORDS = {
  unlimited: "Unlimited",
  endUnlimited: "End auto, unlimited rounds",
};

const VOLUME_PATH =
  "M11 5 6 9H3v6h3l5 4zM15 9a4 4 0 0 1 0 6m3-9a8 8 0 0 1 0 12";
const SILENCE_PATH = "M11 5 6 9H3v6h3l5 4zM16 10l4 4m0-4-4 4";
const ENTER_FS_PATH =
  "M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3";
const EXIT_FS_PATH =
  "M8 3v3a2 2 0 0 1-2 2H3m13-5v3a2 2 0 0 0 2 2h3M3 16h3a2 2 0 0 1 2 2v3m13-5h-3a2 2 0 0 0-2 2v3";
const CHANNEL_NAMES: Record<Channel, string> = {
  effect: "Sound effects",
  ambience: "Ambience",
  music: "Music",
};

/** Each of these writes only what changed. */
const setText = (element: HTMLElement, text: string) => {
  if (element.textContent !== text) element.textContent = text;
};
const setAttribute = (element: Element, name: string, value: string) => {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
};
const setDisabled = (element: HTMLButtonElement, disabled: boolean) => {
  if (element.disabled !== disabled) element.disabled = disabled;
};
const setHidden = (element: HTMLElement, hidden: boolean) => {
  if (element.hidden !== hidden) element.hidden = hidden;
};

/** iPadOS calls itself a Mac. */
function isMobile(window: Window): boolean {
  const { userAgent, maxTouchPoints } = window.navigator;
  return (
    /Android|iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)
  );
}

export function mountControls({
  page,
  canvas,
  title,
  rules,
  read,
  spin: askForRound,
  skip,
  stopReels,
  chooseBet,
  money,
  mixer,
  reset,
  now,
}: ControlsOptions): Controls {
  const window = page.defaultView;
  if (!window) throw new Error("The page is in no window.");
  const root = page.documentElement;
  const listening = new AbortController();
  const { signal } = listening;
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
  const touch = window.matchMedia("(any-pointer: coarse)");
  const mobile = isMobile(window);

  const make = <Tag extends keyof HTMLElementTagNameMap>(
    tag: Tag,
    className = "",
    text = "",
  ): HTMLElementTagNameMap[Tag] => {
    const element = page.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };
  const button = (className: string, label?: string) => {
    const element = make("button", className);
    element.type = "button";
    if (label) element.setAttribute("aria-label", label);
    // A pressed button takes the focus, and one dragged off gets no click to give it back.
    element.addEventListener("mousedown", (press) => press.preventDefault());
    return element;
  };
  const svg = (name: string) =>
    page.createElementNS("http://www.w3.org/2000/svg", name);
  const path = (d: string) => {
    const element = svg("path");
    element.setAttribute("d", d);
    return element;
  };
  const icon = (d: string, viewBox = "0 0 24 24") => {
    const element = svg("svg");
    element.setAttribute("viewBox", viewBox);
    element.setAttribute("aria-hidden", "true");
    element.append(path(d));
    return element;
  };
  const spinIcon = () => {
    const drawing = svg("svg");
    drawing.setAttribute("viewBox", "0 0 64 64");
    drawing.setAttribute("aria-hidden", "true");
    drawing.setAttribute("class", "double");
    for (const turn of ["", "rotate(180 32 32)"]) {
      const half = svg("g");
      if (turn) half.setAttribute("transform", turn);
      const arc = path("M13 29a19.3 19.3 0 0 1 33.6-9.8");
      arc.setAttribute("fill", "none");
      arc.setAttribute("stroke", "currentColor");
      arc.setAttribute("stroke-linecap", "round");
      arc.setAttribute("stroke-width", "6.1");
      const head = path(
        "M51.5 10.8Q53 10 53 11.8L52.7 26.2Q52.6 27.7 51 27.4L37.1 23.7Q35.4 23.3 36.7 22.1Z",
      );
      head.setAttribute("fill", "currentColor");
      half.append(arc, head);
      drawing.append(half);
    }
    return drawing;
  };

  const layer = make("div", "sb-page");
  const overlay = make("div", "sb-overlay");
  overlay.style.visibility = "hidden";
  Object.assign(overlay.dataset, {
    layout: "portrait",
  });

  const header = make("header");
  const credit = make(
    "span",
    "sb-credit",
    "Built with Slotbench · © 2026 Dylan Heyes",
  );
  const actions = make("div", "sb-actions");
  const audioButton = button("sb-audio", "Sound");
  audioButton.hidden = !mixer;
  const audioIcon = icon(VOLUME_PATH);
  audioButton.append(audioIcon);
  const fullscreenButton = button("sb-fullscreen");
  const fullscreenIcon = icon(ENTER_FS_PATH);
  fullscreenButton.append(fullscreenIcon);
  const menuButton = button("sb-menu", "Game menu");
  menuButton.append(icon("M4 8h16M4 15h16"));
  actions.append(audioButton, fullscreenButton, menuButton);
  header.append(credit, actions);

  const controls = make("div", "sb-controls");
  controls.setAttribute("role", "group");
  controls.setAttribute("aria-label", "Game controls");
  const funds = make("div", "figure sb-funds");
  const balanceView = make("strong");
  funds.append(make("small", "", "Balance"), balanceView);
  const resultView = make("div", "figure sb-result");
  // From the start, so that nothing fades as the page comes.
  resultView.setAttribute("data-kind", "none");
  const resultLabel = make("small", "", "Win");
  const winView = make("strong");
  resultView.append(resultLabel, winView);
  const betButton = button("figure sb-bet");
  const betLabel = make("small");
  betLabel.append("Bet ", icon("m2 6 4-4 4 4", "0 0 12 8"));
  const betView = make("strong");
  betButton.append(betLabel, betView);
  const playButton = button("sb-play", "Spin");
  const ring = svg("svg");
  ring.setAttribute("viewBox", "0 0 100 100");
  ring.setAttribute("aria-hidden", "true");
  ring.setAttribute("class", "sb-ring");
  const circle = (name: string) => {
    const element = svg("circle");
    element.setAttribute("class", name);
    element.setAttribute("cx", "50");
    element.setAttribute("cy", "50");
    element.setAttribute("r", "47");
    return element;
  };
  const ringRun = circle("run");
  ring.append(circle("track"), ringRun);
  const disc = make("span", "sb-disc");
  disc.setAttribute("aria-hidden", "true");
  const turn = make("span", "sb-turn");
  turn.append(spinIcon());
  const square = make("span", "sb-stop");
  const stopCount = make("b");
  square.append(make("i"), stopCount);
  disc.append(turn, square);
  playButton.append(ring, disc);
  const autoButton = button("sb-auto", "Auto play");
  const autoIcon = icon("M19 7a9 9 0 1 0 1.6 9M19 2v5h-5");
  autoIcon.append(path("m8.5 15 3.5-8 3.5 8m-5.7-2h4.5"));
  const autoLabel = make("span", "", "Auto");
  const autoCount = make("small", "sb-auto-count");
  autoCount.hidden = true;
  autoButton.append(autoIcon, autoLabel, autoCount);
  const notice = make("div", "sb-notice");
  notice.hidden = true;
  notice.append(make("span", "", "Connection lost."));
  controls.append(funds, resultView, betButton, playButton, autoButton, notice);

  const reader = make("div", "sr");
  reader.setAttribute("role", "status");

  const dialog = make("dialog");
  const inner = make("div", "sb-inner");
  const head = make("div", "sb-head");
  const heading = make("h2");
  heading.id = "sb-heading";
  dialog.setAttribute("aria-labelledby", heading.id);
  const closeButton = button("sb-close", "Close");
  closeButton.append(icon("m6 6 12 12M6 18 18 6"));
  const backButton = button("sb-back", "Back to menu");
  backButton.append(icon("m14 6-6 6 6 6"));
  head.append(backButton, heading, closeButton);
  const section = make("section");
  inner.append(head, section);
  dialog.append(inner);
  const extras = make("div");

  overlay.append(header, controls, reader, dialog);
  layer.append(overlay);
  page.body.append(layer);

  let stopped = false;
  let shownToPlayer = false;
  let opener: HTMLElement | undefined;
  /** Whether the last click was a pointer's, and whether one opened the panel. */
  let clickedByPointer = false;
  let openedByPointer = false;
  /** The button of the open sheet that starts Auto. */
  let autoStart: HTMLButtonElement | undefined;
  /** The rounds that Auto has left, the one under way among them. 0 is Auto off. */
  let remaining: number | typeof UNLIMITED = 0;
  /** The lowest balance that a bet of Auto may leave. Unset without a loss limit. */
  let lossFloor: number | undefined;
  let nextStart = 0;
  /** Whether the last paint still held the controls for the time between two rounds. */
  let waiting = false;
  /** A result stands in the live region, and the next round of Auto leaves it there. */
  let resultSpoken = false;
  let activeRound: number | undefined;
  let turn180: Animation | undefined;
  let turning = false;
  /** The last round whose reels could be stopped. */
  let stoppableRound = 0;
  /** Whether Auto bet the round under way, whose reels are then not stopped. */
  let autoRound = false;
  /** The round whose reels were asked to stop. It has that once. */
  let stoppedRound: number | undefined;
  /** A keyboard's focus that a button lost by turning off, which Spin gets back. */
  let focusOwed = false;
  /** How far the reels' roll is, from 0 at the bet to 1 at the last landing. */
  let rolled = 1;
  let rolledAt = 0;
  let sawReels = false;
  let painted = "";
  let fullscreenAttempted = Boolean(page.fullscreenElement);
  let skippedByTap = false;

  const announce = (message: string) => {
    reader.textContent = message;
  };

  const fullscreenSupported = () =>
    page.fullscreenEnabled && typeof root.requestFullscreen === "function";
  const syncFullscreenButton = () => {
    const full = page.fullscreenElement === root;
    fullscreenButton.hidden = !touch.matches || !fullscreenSupported();
    fullscreenButton.setAttribute(
      "aria-label",
      full ? "Exit full screen" : "Enter full screen",
    );
    fullscreenButton.setAttribute("aria-pressed", String(full));
    fullscreenIcon.firstElementChild?.setAttribute(
      "d",
      full ? EXIT_FS_PATH : ENTER_FS_PATH,
    );
  };
  const refused = (failure: unknown) => {
    console.warn("Full screen is unavailable:", failure);
    announce("Full screen is unavailable.");
  };
  const enterFullscreen = () => {
    fullscreenAttempted = true;
    root.requestFullscreen({ navigationUI: "hide" }).catch(refused);
  };
  const toggleFullscreen = () => {
    if (!fullscreenSupported()) return;
    if (page.fullscreenElement) {
      fullscreenAttempted = true;
      page.exitFullscreen().catch(refused);
    } else enterFullscreen();
  };
  /** The first tap on a phone or tablet asks for full screen, once. */
  const mayTakeScreen = () =>
    mobile &&
    !fullscreenAttempted &&
    !page.fullscreenElement &&
    fullscreenSupported() &&
    !menuButton.disabled;

  /** Whether the next bet of Auto fits the balance and the loss limit. */
  const withinLimits = ({ balance, bet }: ControlsState) =>
    balance >= bet && (lossFloor === undefined || balance - bet >= lossFloor);

  const canStart = (state: ControlsState) =>
    !stopped &&
    shownToPlayer &&
    !dialog.open &&
    !page.hidden &&
    state.ready &&
    state.phase === "idle" &&
    !state.disconnected &&
    state.balance >= state.bet &&
    now() >= nextStart;

  /** Whether a bet of Auto could be placed now, once its sheet is closed. */
  const mayStartAuto = (state: ControlsState) =>
    !page.hidden &&
    state.ready &&
    state.phase === "idle" &&
    !state.disconnected &&
    state.balance >= state.bet &&
    now() >= nextStart;

  /** What the round shows is skipped. While the reels roll there is nothing to skip. */
  const maySkip = (state: ControlsState) =>
    !dialog.open &&
    state.phase !== "idle" &&
    !state.awaiting &&
    state.landsIn < 0;

  const canStop = (state: ControlsState) =>
    remaining === 0 &&
    !autoRound &&
    !turning &&
    stoppedRound !== state.roundId &&
    !state.awaiting &&
    state.ready &&
    !state.disconnected &&
    state.quickStop &&
    state.canStopSoon;

  /**
   * The ring goes on by the share of the time left that has passed, so it never runs
   * back, also when a late answer or an anticipation puts the landing off.
   */
  const paintRing = ({ landsIn, phase }: ControlsState) => {
    if (rolled < 1) {
      const at = now();
      const passed = Math.max(0, at - rolledAt);
      rolledAt = at;
      if (reduce.matches) rolled = 1;
      else if (landsIn >= 0) {
        sawReels = true;
        rolled =
          landsIn + passed > 0
            ? rolled + ((1 - rolled) * passed) / (landsIn + passed)
            : 1;
      } else if (sawReels || phase === "idle") rolled = 1;
    }
    const eased = rolled * rolled * (3 - 2 * rolled);
    setAttribute(
      ringRun,
      "stroke-dashoffset",
      (RING_LENGTH * (1 - eased)).toFixed(2),
    );
  };

  const paint = (state: ControlsState) => {
    waiting = now() < nextStart;
    const working = state.phase !== "idle" || waiting;
    const { disconnected, bet } = state;
    if (autoStart) setDisabled(autoStart, !mayStartAuto(state));
    const soundOn = mixer?.read().sound ?? false;
    const low = state.balance < bet && state.phase === "idle";
    const stoppable = canStop(state);
    if (state.canStopSoon) stoppableRound = state.roundId;
    // The answer is here and the reels are only coming up to speed, before Stop.
    const comingUp =
      remaining === 0 &&
      !autoRound &&
      state.quickStop &&
      !state.awaiting &&
      !state.disconnected &&
      state.landsIn >= 0 &&
      stoppableRound !== state.roundId &&
      stoppedRound !== state.roundId;
    const bright = turning || comingUp;
    const action =
      remaining !== 0
        ? "auto"
        : stoppable
          ? "stop"
          : disconnected || !state.ready || low || working
            ? "wait"
            : "spin";
    // The word and the kind change together with the amount.
    const kind =
      state.shownWin > 0 ? (state.word === "Win" ? "win" : "returned") : "none";
    // The time left changes in every frame and is the ring's alone.
    const signature = JSON.stringify([
      { ...state, landsIn: state.landsIn >= 0 },
      remaining,
      soundOn,
      action,
      kind,
      working,
      bright,
      stoppedRound,
    ]);
    if (painted === signature) return;
    painted = signature;

    setText(balanceView, money(state.balance));
    setText(betView, money(bet));
    setAttribute(resultView, "data-kind", kind);
    // What has gone keeps its words while it fades.
    if (kind !== "none" || winView.textContent === "") {
      setText(winView, money(state.shownWin));
      setText(resultLabel, state.word);
    }
    setAttribute(betButton, "aria-label", `Bet ${money(bet)} demo credits`);

    const playHadFocus = page.activeElement === playButton;
    const off = action === "wait";
    if (off && playHadFocus && playButton.matches(":focus-visible")) {
      focusOwed = true;
    }
    setAttribute(playButton, "data-action", action);
    setAttribute(playButton, "data-turning", String(bright));
    setDisabled(playButton, off);
    setAttribute(playButton, "aria-disabled", String(off));
    setAttribute(
      playButton,
      "aria-label",
      remaining !== 0
        ? "Stop auto play"
        : stoppable
          ? "Stop reels"
          : disconnected
            ? "Connection lost"
            : low
              ? "Low balance"
              : stoppedRound === state.roundId && state.landsIn >= 0
                ? "Stopping reels"
                : state.awaiting
                  ? "Waiting for spin response"
                  : working
                    ? "Round in progress"
                    : "Spin",
    );
    setText(
      stopCount,
      remaining !== 0 && remaining !== UNLIMITED ? String(remaining) : "",
    );

    // In Auto's place, a demo that has run out starts over.
    const over = low && remaining === 0 && reset !== undefined;
    const mode =
      remaining !== 0 ? "end" : over ? "reset" : low ? "low" : "open";
    // Not `hidden`: its row keeps its height, so that no other control moves.
    setAttribute(
      autoButton,
      "data-absent",
      String(!state.autoAllowed && !over),
    );
    const autoHadFocus = page.activeElement === autoButton;
    setDisabled(
      autoButton,
      !state.ready ||
        disconnected ||
        (remaining === 0 && (working || (low && !over))),
    );
    setAttribute(autoButton, "aria-pressed", String(remaining !== 0));
    setAttribute(
      autoButton,
      "aria-label",
      remaining === UNLIMITED
        ? AUTO_WORDS.endUnlimited
        : remaining !== 0
          ? `End auto, ${remaining} ${remaining === 1 ? "round" : "rounds"} left`
          : over
            ? "Reset demo"
            : low
              ? "Low balance"
              : "Auto play",
    );
    setAttribute(autoButton, "data-mode", mode);
    setText(
      autoLabel,
      remaining !== 0
        ? "End auto"
        : over
          ? "Reset demo"
          : low
            ? "Low balance"
            : "Auto",
    );
    setText(
      autoCount,
      remaining === UNLIMITED
        ? AUTO_WORDS.unlimited
        : remaining !== 0
          ? `${remaining} left`
          : over
            ? "Low balance"
            : "",
    );
    setHidden(autoCount, remaining === 0 && !over);

    setDisabled(
      betButton,
      disconnected || !state.ready || working || remaining !== 0,
    );
    setDisabled(menuButton, !state.ready);
    // A button that is turned off loses the focus of a keyboard. It goes to Spin, with
    // a balance below the bet to Bet, and else to the menu.
    const lostAuto = autoHadFocus && autoButton.disabled;
    const lostSpin = playHadFocus && low && playButton.disabled;
    if (lostSpin || (lostAuto && (low || disconnected || !state.ready))) {
      const next = !playButton.disabled
        ? playButton
        : low && !betButton.disabled
          ? betButton
          : menuButton;
      next.focus({ preventScroll: true });
      focusOwed = false;
    } else if (lostAuto) focusOwed = true;
    // Owed until Spin can be used, or a round is over and there is too little for one.
    if (focusOwed && (!playButton.disabled || (low && !working))) {
      const held = page.activeElement;
      // Not where the player has moved it in the meantime.
      if (!held || held === page.body || held.matches(":disabled")) {
        const next = !playButton.disabled
          ? playButton
          : !betButton.disabled
            ? betButton
            : menuButton;
        next.focus({ preventScroll: true });
      }
      focusOwed = false;
    }
    setDisabled(fullscreenButton, !state.ready);
    if (mixer) {
      setDisabled(audioButton, !state.ready);
      setAttribute(audioButton, "aria-pressed", String(soundOn));
      setAttribute(
        audioButton,
        "aria-label",
        soundOn ? "Mute sound" : "Unmute sound",
      );
      const drawing = audioIcon.firstElementChild;
      if (drawing) {
        setAttribute(drawing, "d", soundOn ? VOLUME_PATH : SILENCE_PATH);
      }
    }
    setHidden(notice, !disconnected);
  };

  const endAuto = () => {
    if (remaining === 0) return;
    gesture.invalidate();
    remaining = 0;
    announce("Auto play off. Any current round will finish.");
    paint(read());
  };

  const startRound = (quietly = false): boolean => {
    const state = read();
    if (!canStart(state)) return false;
    // Before the call, which may sync in the middle.
    const started = now();
    autoRound = remaining !== 0;
    rolled = 0;
    rolledAt = started;
    sawReels = false;
    nextStart = started + (autoRound ? AUTO_ROUND_MS : ROUND_MS);
    if (!askForRound()) {
      nextStart = 0;
      endAuto();
      return false;
    }
    activeRound = read().roundId;
    if (!reduce.matches && !autoRound) {
      turn180?.cancel();
      turning = true;
      // The sign looks the same after half a turn, so nothing moves when it ends.
      turn180 = turn.animate(
        [{ transform: "rotate(0deg)" }, { transform: "rotate(180deg)" }],
        { duration: TURN_MS, easing: "cubic-bezier(.32,0,.18,1)" },
      );
      turn180.onfinish = () => {
        turning = false;
        if (!stopped) paint(read());
      };
    }
    resultSpoken = false;
    if (!quietly) announce("Spinning");
    paintRing(read());
    paint(read());
    return true;
  };

  const sync = () => {
    if (stopped) return;
    const state = read();
    if (state.disconnected) endAuto();
    gesture.check();
    paintRing(state);
    const settledNow = activeRound !== undefined && state.phase === "idle";
    if (settledNow) {
      activeRound = undefined;
      resultSpoken = true;
      if (remaining !== 0) {
        if (remaining !== UNLIMITED) remaining -= 1;
        if (!withinLimits(state)) remaining = 0;
      }
      const { amount } = state.settled;
      // A round without a result says none, as it shows none.
      const result =
        amount > 0 ? `${resultWord(state.settled)} ${money(amount)}. ` : "";
      announce(`${result}Balance ${money(state.balance)} demo credits.`);
    } else if (state.phase !== "idle") {
      activeRound ??= state.roundId;
    }
    // Checked again right before a bet: the balance or the bet may have changed since.
    if (remaining !== 0 && activeRound === undefined && !withinLimits(state)) {
      endAuto();
      return;
    }
    // Auto asks at a later frame than the one that ends a round: the engine may still be
    // ending it in this call, and would not hear the ask. The result stays spoken.
    if (
      remaining !== 0 &&
      activeRound === undefined &&
      !settledNow &&
      gesture.start(() => startRound(resultSpoken))
    ) {
      return;
    }
    paint(state);
  };

  /** The sheet on its way out. */
  let closing: Animation | undefined;

  const finishClose = (then: (() => void) | undefined) => {
    const leaving = closing;
    closing = undefined;
    // The browser may have closed it already, as on a second Escape.
    if (dialog.open) dialog.close();
    leaving?.cancel();
    if (openedByPointer) {
      giveKeysBack(page);
    } else {
      const target =
        opener?.isConnected && !opener.matches(":disabled")
          ? opener
          : menuButton;
      target.focus({ preventScroll: true });
    }
    opener = undefined;
    then?.();
    sync();
  };

  /** Lets the sheet leave as it came. Asked again while it leaves, it is gone at once. */
  const closePanel = (then?: () => void) => {
    if (!dialog.open) return;
    if (closing || reduce.matches) {
      finishClose(then);
      return;
    }
    closing = dialog.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(8px)" },
      ],
      { duration: CLOSE_MS, easing: "ease-in-out", fill: "forwards" },
    );
    closing.onfinish = () => finishClose(then);
  };

  type Panel = "menu" | "info" | "auto" | "bet" | "audio";
  const HEADINGS: Record<Panel, string> = {
    menu: title,
    info: "Rules & pays",
    auto: "Auto play",
    bet: "Bet per round",
    audio: "Audio",
  };

  const openPanel = (panel: Panel, fromMenu = false) => {
    const state = read();
    gesture.invalidate();
    closing?.cancel();
    closing = undefined;
    if (!dialog.open) {
      openedByPointer = clickedByPointer;
      opener =
        page.activeElement instanceof window.HTMLElement
          ? page.activeElement
          : undefined;
    }
    section.replaceChildren();
    autoStart = undefined;
    heading.textContent = HEADINGS[panel];
    backButton.hidden = !fromMenu;

    const copy = (text: string) => {
      const paragraph = make("p", "", text);
      section.append(paragraph);
      return paragraph;
    };
    const row = (
      label: string,
      onClick: () => void,
      value = "›",
      disabled = false,
    ) => {
      const element = button("row");
      element.textContent = label;
      element.disabled = disabled;
      if (value) element.append(make("b", "", value));
      element.addEventListener("click", onClick);
      section.append(element);
      return element;
    };
    /** A labelled group of choices, one of which is pressed. */
    const chips = <Value>(
      className: string,
      label: string,
      items: readonly (readonly [Value, string])[],
      selected: Value,
      pick: (value: Value) => void,
    ) => {
      const name = make("span", "sb-lab", label);
      name.id = `sb-lab-${className}`;
      const group = make("div", `chips ${className}`);
      group.setAttribute("role", "group");
      group.setAttribute("aria-labelledby", name.id);
      const choices = items.map(([value, text]) => {
        const choice = button("");
        choice.textContent = text;
        choice.setAttribute("aria-pressed", String(value === selected));
        choice.addEventListener("click", () => {
          for (const other of choices) {
            other.setAttribute("aria-pressed", String(other === choice));
          }
          pick(value);
        });
        return choice;
      });
      group.append(...choices);
      section.append(name, group);
    };

    if (panel === "audio" && mixer) {
      for (const channel of mixer.channels) {
        const line = make("div", "mix-level");
        const label = make("label", "", CHANNEL_NAMES[channel]);
        const range = make("input");
        range.type = "range";
        range.min = "0";
        range.max = "100";
        range.step = "1";
        range.value = String(mixer.read()[channel]);
        range.id = `sb-mix-${channel}`;
        label.htmlFor = range.id;
        const level = make("output");
        level.setAttribute("for", range.id);
        const showLevel = () => {
          level.value = `${range.value}%`;
          range.setAttribute("aria-valuetext", level.value);
        };
        showLevel();
        range.addEventListener("input", () => {
          mixer.set(channel, range.valueAsNumber);
          showLevel();
        });
        line.append(label, level, range);
        section.append(line);
      }
    } else if (panel === "bet") {
      if (state.bets.length <= 1) {
        copy(`Fixed bet · ${money(state.bet)} demo credits per round.`);
      } else {
        // One tap chooses and closes, once the choice can be seen.
        chips(
          "bets",
          "Demo credits per round",
          state.bets.map((bet) => [bet, money(bet)] as const),
          state.bet,
          (bet) => {
            chooseBet(bet);
            const chosen = read().bet;
            paint(read());
            announce(`Bet ${money(chosen)} demo credits.`);
            window.setTimeout(
              () => {
                if (!signal.aborted && heading.textContent === HEADINGS.bet) {
                  closePanel();
                }
              },
              reduce.matches ? 0 : 150,
            );
          },
        );
      }
    } else if (panel === "auto") {
      copy(
        `${money(state.bet)} demo credits a round. End auto at any time. The current round always finishes.`,
      );
      // Unlimited is first, and chosen each time the sheet opens.
      let rounds: number | undefined;
      let loss: number | undefined;
      const choices = (
        values: readonly number[],
        format: (value: number) => string,
      ) => [
        [undefined, AUTO_WORDS.unlimited] as const,
        ...values.map((value) => [value, format(value)] as const),
      ];
      chips(
        "rounds",
        "Rounds",
        choices(AUTO_ROUNDS, String),
        rounds,
        (value) => {
          rounds = value;
          summarise();
        },
      );
      chips(
        "losses",
        "Net loss limit",
        choices(
          LOSS_LIMITS.map((times) => times * state.bet),
          money,
        ),
        loss,
        (value) => {
          loss = value;
          summarise();
        },
      );
      const summary = copy("");
      summary.className = "sb-sum";
      summary.setAttribute("aria-live", "polite");
      const summarise = () => {
        const many =
          rounds === undefined ? "Unlimited rounds" : `${rounds} rounds`;
        summary.textContent =
          loss === undefined
            ? `${many}, no net loss limit. Auto stops if you can’t cover the next bet.`
            : `${many}. Stops before the next bet could take you more than ${money(loss)} below your balance now.`;
      };
      summarise();
      // It acts on the release of a press that began while it could be used.
      let pressed = false;
      const start = row("Start auto play", () => {}, "", !mayStartAuto(state));
      start.classList.add("primary");
      start.addEventListener("pointerdown", () => {
        pressed = !start.disabled;
      });
      start.addEventListener("pointercancel", () => {
        pressed = false;
      });
      start.addEventListener("keydown", (event) => {
        if (event.repeat) event.preventDefault();
      });
      start.addEventListener("click", (event) => {
        const fromPress = pressed;
        pressed = false;
        if (fromPointer(event) && !fromPress) return;
        if (!mayStartAuto(read())) return;
        remaining = rounds ?? UNLIMITED;
        lossFloor = loss === undefined ? undefined : read().balance - loss;
        // Said at the press, while the sheet still leaves.
        paint(read());
        // Closing the panel syncs, and that asks for the first round.
        closePanel(() => {
          if (remaining !== 0) autoButton.focus({ preventScroll: true });
        });
      });
      autoStart = start;
    } else if (panel === "info") {
      for (const rule of rules) copy(rule);
      copy("Demo credits have no cash value.");
      copy(
        "Amounts include any returned stake. Only a return above the bet counts as a win.",
      );
    } else {
      copy(`Demo credits · ${money(state.balance)}`);
      row("Rules & pays", () => openPanel("info", true));
      if (remaining !== 0) {
        row("End auto after this round", () => {
          endAuto();
          closePanel();
        });
      } else if (state.autoAllowed) {
        row(
          "Auto play",
          () => openPanel("auto", true),
          "›",
          autoButton.disabled || state.balance < state.bet,
        );
      }
      if (mixer) {
        const sound = row(
          "Sound",
          () => {
            mixer.toggle();
            const on = mixer.read().sound;
            sound.setAttribute("aria-checked", String(on));
            if (sound.lastElementChild) {
              sound.lastElementChild.textContent = on ? "On" : "Off";
            }
            paint(read());
          },
          mixer.read().sound ? "On" : "Off",
        );
        sound.setAttribute("role", "switch");
        sound.setAttribute("aria-checked", String(mixer.read().sound));
        row("Audio", () => openPanel("audio", true));
      }
      if (fullscreenSupported() && !touch.matches) {
        row(page.fullscreenElement ? "Exit full screen" : "Full screen", () => {
          closePanel();
          toggleFullscreen();
        });
      }
      section.append(extras);
    }

    if (!dialog.open) {
      dialog.showModal();
      if (!reduce.matches) {
        dialog.animate(
          [
            { opacity: 0, transform: "translateY(8px)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: 190, easing: "ease-in-out" },
        );
      }
    }
    dialog.scrollTop = 0;
    closeButton.focus({ preventScroll: true });
  };

  const gesture = createSpinGesture({
    page,
    button: playButton,
    autoButton,
    eligible: () => canStart(read()),
    round: () => read().roundId,
    isAutoActive: () => remaining !== 0,
    stopAuto: endAuto,
    // As painted: the press is for the button that the player sees.
    isStoppable: () => !dialog.open && playButton.dataset["action"] === "stop",
    isSkippable: () => maySkip(read()),
    skip,
    stopReels() {
      stoppedRound = read().roundId;
      stopReels();
      announce("Stopping reels");
      paint(read());
    },
    spin(event) {
      // A touch takes the screen in the same release that pays.
      if (
        event instanceof window.PointerEvent &&
        event.isTrusted &&
        event.type === "pointerup" &&
        event.pointerType === "touch" &&
        mayTakeScreen()
      ) {
        enterFullscreen();
      }
      startRound();
    },
  });

  const on = (target: EventTarget, type: string, listener: () => void) =>
    target.addEventListener(type, listener, { signal });

  // After a pointer's click Space goes to the game again, and not to the button that has
  // the focus. A key or a screen reader stays where it is, and so does the open panel.
  overlay.addEventListener(
    "click",
    (event) => {
      clickedByPointer = fromPointer(event);
    },
    { capture: true, signal },
  );
  overlay.addEventListener(
    "click",
    () => {
      if (clickedByPointer && !dialog.open) giveKeysBack(page);
    },
    { signal },
  );
  on(menuButton, "click", () => openPanel("menu"));
  on(audioButton, "click", () => {
    mixer?.toggle();
    paint(read());
  });
  on(fullscreenButton, "click", toggleFullscreen);
  on(autoButton, "click", () => {
    if (autoButton.dataset["mode"] === "reset") {
      reset?.();
      sync();
      announce(`Balance ${money(read().balance)} demo credits.`);
      return;
    }
    if (remaining === 0) {
      openPanel("auto");
      return;
    }
    endAuto();
  });
  on(betButton, "click", () => openPanel("bet"));
  on(closeButton, "click", () => closePanel());
  on(backButton, "click", () => openPanel("menu"));
  dialog.addEventListener(
    "click",
    (event) => {
      if (event.target === dialog) closePanel();
    },
    { signal },
  );
  dialog.addEventListener(
    "cancel",
    (event) => {
      event.preventDefault();
      closePanel();
    },
    { signal },
  );
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      const state = read();
      // A tap skips what the round shows. While the reels roll it does nothing.
      skippedByTap = event.isPrimary && event.button === 0 && maySkip(state);
      if (skippedByTap) skip();
    },
    { signal },
  );
  canvas.addEventListener(
    "click",
    (event) => {
      if (
        !skippedByTap &&
        event.isTrusted &&
        "pointerType" in event &&
        event.pointerType === "touch" &&
        mayTakeScreen()
      ) {
        enterFullscreen();
      }
    },
    { signal },
  );
  canvas.addEventListener("webglcontextlost", endAuto, { signal });
  on(page, "visibilitychange", () => {
    if (page.hidden) endAuto();
    else sync();
  });
  on(page, "fullscreenchange", () => {
    fullscreenAttempted = true;
    syncFullscreenButton();
  });
  on(touch, "change", syncFullscreenButton);

  const fit = () => {
    const { clientWidth: width, clientHeight: height } = layer;
    const landscape = width >= height;
    overlay.dataset["layout"] = landscape ? "landscape" : "portrait";
    const mark = (name: string, is: boolean) => {
      if (is) overlay.dataset[name] = "true";
      else delete overlay.dataset[name];
    };
    mark("compact", landscape && height <= 390);
    mark("narrow", !landscape && width <= 375);
  };
  const resizes = new window.ResizeObserver(fit);
  resizes.observe(layer);
  // Also at the resize itself: what avoids the controls measures them then.
  window.addEventListener("resize", fit, { signal });
  fit();
  syncFullscreenButton();
  paint(read());

  return {
    sync,
    // As painted, not as the clock stands now: else the page stops following frames
    // while a control that only time turns on again is still off.
    isBusy: () => remaining !== 0 || waiting,
    endAuto,
    roundFailed() {
      activeRound = undefined;
      nextStart = 0;
      turn180?.cancel();
      turning = false;
      rolled = 1;
      endAuto();
      sync();
    },
    show() {
      shownToPlayer = true;
      overlay.style.visibility = "";
      sync();
    },
    closePanel,
    extras,
    stop() {
      if (stopped) return;
      stopped = true;
      turn180?.cancel();
      closing?.cancel();
      if (dialog.open) dialog.close();
      resizes.disconnect();
      gesture.stop();
      listening.abort();
      layer.remove();
    },
  };
}
