/** @typedef {'c' | 'l' | 'b' | 's' | 'd' | '7'} SymbolName */
/** @typedef {{ strips: string[], pays: Record<SymbolName, number[]> }} Game */

const paylines = [
  [2, 2, 2, 2, 2],
  [1, 1, 1, 1, 1],
  [2, 1, 0, 1, 2],
  [0, 0, 0, 0, 0],
  [0, 1, 2, 1, 0],
];

/** @type {[Game, Game]} */
export const games = [
  {
    strips: [
      "cbdlcsbl7c",
      "ldcbclsbc7",
      "clsbdcblc7",
      "cblc7lbdsc",
      "scbl7dcblc",
    ],
    pays: {
      7: [2, 10, 100],
      c: [0.1, 0.5, 1],
      l: [0.2, 0.5, 2],
      b: [0.5, 2, 5],
      s: [0.5, 3, 10],
      d: [1, 5, 25],
    },
  },
  {
    strips: [
      "dddldsb77c",
      "ddcbdlsbd7",
      "dlsdddbdc7",
      "dbls7lbdsc",
      "scbl7dsblc",
    ],
    pays: {
      7: [2, 10, 100],
      c: [0.2, 3.6, 9.1],
      l: [0.7, 3.6, 7.7],
      b: [0.9, 4.6, 11.3],
      s: [0.9, 4.6, 24.2],
      d: [1, 5, 25],
    },
  },
];

/**
 * Score five reel stops on a $1 spin and identify the winning board cells.
 * @param {Game} game
 * @param {readonly number[]} stops
 */
export function score(game, stops) {
  /** @param {number} reel @param {number} row */
  function on(reel, row) {
    const strip = game.strips[reel] ?? "";
    return strip.charAt(((stops[reel] ?? 0) + row) % strip.length);
  }

  let win = 0;
  /** @type {Set<number>} */
  const lit = new Set();
  for (const line of paylines) {
    const symbol = /** @type {SymbolName} */ (on(0, line[0] ?? 0));
    let count = 1;
    while (count < 5 && on(count, line[count] ?? 0) === symbol) count++;
    if (count < 3) continue;
    win += game.pays[symbol][count - 3] ?? 0;
    for (let reel = 0; reel < count; reel++)
      lit.add((line[reel] ?? 0) * 5 + reel);
  }
  return { win, lit, on };
}
