/** @typedef {import("./breed-games.js").Game} Game */

/**
 * The two games in “Same 96%, very different night”, as Emotiona made them from
 * Orchard Lines with Low and with Extreme volatility at a 96% return. They keep
 * its five paylines, so `score` in breed-games.js plays them.
 * @type {{ calm: Game, wild: Game }}
 */
export const games = {
  calm: {
    strips: ["cbdlcscccl", "ldcbclsccc", "clsdb7cccl", "cbd7lscccl", "scbd7clccl"],
    pays: {
      7: [7.7, 49, 100],
      c: [0.5, 2, 5],
      l: [0.7, 2, 25],
      b: [3, 5.3, 100],
      s: [3, 25, 100],
      d: [3.8, 49, 100],
    },
  },
  wild: {
    strips: ["cbdl7sbdcl", "ldcb7lsdcb", "clsdb7bdcl", "cbd7lsbdcl", "scbd7dlbcl"],
    pays: {
      7: [5, 500, 750],
      c: [0.2, 1, 25],
      l: [0.5, 1, 25],
      b: [1.9, 3, 60],
      s: [1.9, 9.5, 60],
      d: [2, 10, 150],
    },
  },
};
