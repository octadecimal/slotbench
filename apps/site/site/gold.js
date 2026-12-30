import { required } from "./figure.js";

/** @param {HTMLElement} group */
function arrowNav(group) {
  group.addEventListener("keydown", (event) => {
    if (!(event instanceof KeyboardEvent) || event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = /** @type {HTMLButtonElement[]} */ (
      [...group.querySelectorAll("button")].filter((button) => !button.disabled)
    );
    if (buttons.length < 2) return;
    const current = buttons.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (current < 0) return;
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = buttons[(current + step + buttons.length) % buttons.length];
    next?.focus();
  });
}

/** @param {HTMLElement} box */
function coinsFigure(box) {
  const choices = required(box.querySelector(".choices"));
  const caption = required(box.querySelector("figcaption .cap-text"));
  const live = required(box.querySelector(".sr[role='status']"));
  if (
    !(choices instanceof HTMLElement) ||
    !(caption instanceof HTMLElement) ||
    !(live instanceof HTMLElement)
  ) {
    throw new Error("Incomplete coins figure");
  }

  const buttons = /** @type {HTMLButtonElement[]} */ ([...choices.querySelectorAll("button[data-choice]")]);
  if (!buttons.length) throw new Error("Missing coin choice buttons");

  arrowNav(choices);

  /** @type {Record<string, string>} */
  const feedback = {
    coin: "That’s what we got. We asked for a gold ingot.",
    ingot: "Yes! A gold ingot. Six tries and still no corners.",
    bar: "That’s what we wanted. We typed “gold ingot”.",
  };

  let picked = false;

  /** @param {HTMLButtonElement} chosen */
  function pick(chosen) {
    if (picked || chosen.disabled) return;
    picked = true;
    const choice = chosen.dataset.choice ?? "";

    for (const button of buttons) {
      const isReader = button === chosen;
      const isAnswer = button.dataset.choice === "ingot";
      button.disabled = true;
      button.setAttribute("aria-pressed", String(isReader));
      button.classList.toggle("you", isReader);
      button.classList.toggle("answer", isAnswer);
      button.classList.toggle("agreed", isReader && isAnswer);
      button.classList.toggle("dim", !isReader && !isAnswer);
    }

    const message = feedback[choice] ?? "We asked for a gold ingot.";
    caption.textContent = message;
    live.textContent = message;
  }

  for (const button of buttons) {
    button.addEventListener("click", () => pick(button));
  }
}

/**
 * @param {HTMLElement} box
 * @param {(mode: string) => { caption: string; status: string }} describe
 */
function compareFigure(box, describe) {
  const switchBar = required(box.querySelector(".switch-bar"));
  const caption = required(box.querySelector("figcaption .cap-text"));
  const live = required(box.querySelector(".sr[role='status']"));
  const stage = required(box.querySelector(".stage"));
  if (
    !(switchBar instanceof HTMLElement) ||
    !(caption instanceof HTMLElement) ||
    !(live instanceof HTMLElement) ||
    !(stage instanceof HTMLElement)
  ) {
    throw new Error("Incomplete compare figure");
  }

  const buttons = /** @type {HTMLButtonElement[]} */ ([...switchBar.querySelectorAll("button[data-mode]")]);
  const frames = /** @type {HTMLImageElement[]} */ ([...stage.querySelectorAll("img[data-frame]")]);
  if (buttons.length < 2 || frames.length < 2) throw new Error("Missing compare controls");

  arrowNav(switchBar);

  /** @param {string} mode */
  function select(mode) {
    const currentButton = buttons.find((button) => button.getAttribute("aria-pressed") === "true");
    if (currentButton?.dataset.mode === mode) return;

    for (const button of buttons) {
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    }
    for (const frame of frames) {
      const active = frame.dataset.frame === mode;
      frame.classList.toggle("is-active", active);
      frame.setAttribute("aria-hidden", String(!active));
    }

    const next = describe(mode);
    caption.textContent = next.caption;
    live.textContent = next.status;
  }

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const mode = button.dataset.mode;
      if (mode) select(mode);
    });
  }
}

/** @param {HTMLElement} box */
function pickerFigure(box) {
  const grid = required(box.querySelector(".picker-grid.js-only"));
  const selectedNameEl = required(box.querySelector("[data-selected-name]"));
  const sourcesEl = required(box.querySelector(".sources"));
  const caption = required(box.querySelector("figcaption .cap-text"));
  const live = required(box.querySelector(".sr[role='status']"));
  if (
    !(grid instanceof HTMLElement) ||
    !(selectedNameEl instanceof HTMLElement) ||
    !(sourcesEl instanceof HTMLElement) ||
    !(caption instanceof HTMLElement) ||
    !(live instanceof HTMLElement)
  ) {
    throw new Error("Incomplete picker figure");
  }

  const tiles = /** @type {HTMLButtonElement[]} */ ([...grid.querySelectorAll("button[data-symbol]")]);
  const sourceButtons = /** @type {HTMLButtonElement[]} */ ([...sourcesEl.querySelectorAll("button[data-set]")]);
  const masqTiles = /** @type {HTMLImageElement[]} */ ([...document.querySelectorAll("#masquerade [data-masq-symbol]")]);
  if (tiles.length !== 6 || sourceButtons.length !== 3) throw new Error("Incomplete picker controls");

  arrowNav(grid);
  arrowNav(sourcesEl);

  /** @param {string} id @param {number} set */
  function syncMasquerade(id, set) {
    for (const tile of masqTiles) {
      if (tile.dataset.masqSymbol === id) {
        tile.src = `/blog/gold/${id}-${set}.webp`;
      }
    }
  }

  /** @type {Record<string, number>} */
  const chosen = {};
  for (const tile of tiles) {
    const id = tile.dataset.symbol;
    if (id) {
      const set = Number(tile.dataset.source ?? "1");
      chosen[id] = set;
      syncMasquerade(id, set);
    }
  }

  let activeId = tiles.find((tile) => tile.getAttribute("aria-pressed") === "true")?.dataset.symbol ?? "mask";

  /** @param {string} id */
  function selectTile(id) {
    activeId = id;
    const activeTile = tiles.find((tile) => tile.dataset.symbol === id);
    const name = activeTile?.dataset.name ?? id;
    selectedNameEl.textContent = name;

    for (const tile of tiles) {
      tile.setAttribute("aria-pressed", String(tile.dataset.symbol === id));
    }

    const currentSet = chosen[id] ?? 1;
    const variants = activeTile?.dataset.variants?.split("|") ?? [];
    caption.textContent = describePick(id, currentSet);
    for (const button of sourceButtons) {
      const set = Number(button.dataset.set ?? "1");
      button.setAttribute("aria-pressed", String(set === currentSet));
      const img = button.querySelector("img");
      if (img instanceof HTMLImageElement) {
        img.src = `/blog/gold/${id}-${set}.webp`;
      }
      const descId = button.getAttribute("aria-describedby");
      const descEl = descId ? document.getElementById(descId) : null;
      const text = variants[set - 1];
      if (descEl && text) descEl.textContent = text;
    }
  }

  /** @param {string} id @param {number} set */
  function describePick(id, set) {
    if (id === "mask") {
      if (set === 1) return "Gold or silver?";
      if (set === 2) return chosen.rose === 1 ? "Silver mask. Same red rose." : "Silver mask.";
      return "A little more gold.";
    }
    const tile = tiles.find((item) => item.dataset.symbol === id);
    const name = tile?.dataset.name ?? id;
    return `${name} from Set ${set}.`;
  }

  for (const tile of tiles) {
    tile.addEventListener("click", () => {
      const id = tile.dataset.symbol;
      if (!id) return;
      selectTile(id);
      const name = tile.dataset.name ?? id;
      live.textContent = `${name}, Set ${chosen[id] ?? 1}.`;
    });
  }

  for (const button of sourceButtons) {
    button.addEventListener("click", () => {
      const set = Number(button.dataset.set ?? "1");
      if (chosen[activeId] === set) return;
      chosen[activeId] = set;

      const activeTile = tiles.find((tile) => tile.dataset.symbol === activeId);
      if (activeTile) {
        activeTile.dataset.source = String(set);
        const img = activeTile.querySelector("img");
        if (img instanceof HTMLImageElement) {
          img.src = `/blog/gold/${activeId}-${set}.webp`;
        }
      }
      syncMasquerade(activeId, set);

      for (const item of sourceButtons) {
        item.setAttribute("aria-pressed", String(Number(item.dataset.set ?? "1") === set));
      }

      const message = describePick(activeId, set);
      caption.textContent = message;
      const name = activeTile?.dataset.name ?? activeId;
      live.textContent = activeId === "mask" ? `${name} from Set ${set}. ${message}` : message;
    });
  }
}

document.addEventListener("DOMContentLoaded", () => {
  const coins = document.getElementById("coins");
  if (coins) coinsFigure(coins);

  const bars = document.getElementById("bars");
  if (bars) {
    compareFigure(bars, (mode) =>
      mode === "shape"
        ? {
            caption: "We only asked for one.",
            status: "With shape: two gold bars. We only asked for one.",
          }
        : {
            caption: "Try number two. Bottom left.",
            status: "Name only: one gold coin. Try number two. Bottom left.",
          },
    );
  }

  const picker = document.getElementById("picker");
  if (picker) pickerFigure(picker);
});
