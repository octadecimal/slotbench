import { loadPageGame } from "./game-files.ts";
import { openGame } from "./open-game.ts";

const wantsYardstick = /[?&]yardstick=\d+/.test(location.search);

export const game = wantsYardstick
  ? await import("./yardstick-page.ts").then(({ openYardstickPage }) =>
      openYardstickPage(document),
    )
  : await openGame(document, loadPageGame(document));
