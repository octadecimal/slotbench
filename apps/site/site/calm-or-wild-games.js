/** @typedef {import("./breed-games.js").Game} Game */

/**
 * The two games in “Same 96%, very different night”, as Emotiona made them from
 * Orchard Lines with Low and with Extreme volatility at a 96% return. They keep
 * its five paylines, so `score` in breed-games.js plays them.
 * @type {{ calm: Game, wild: Game }}
 */
export const games = {
  calm: {
    strips: ["cbclcscd7c", "lccbccsdc7", "clscbccdl7", "cbcclscd7l", "scbccdlc7l"],
    pays: {
      7: [10, 49, 100],
      c: [0.5, 1.5, 5.8],
      l: [0.7, 1.5, 7.4],
      b: [2.3, 5, 100],
      s: [2.3, 25, 100],
      d: [5, 25, 100],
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
