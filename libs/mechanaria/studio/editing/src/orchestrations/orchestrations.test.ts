import { expect, it } from "vitest";
import {
  openStandIn,
  orchestrationsGame,
  orchestrationsWorld,
  standInRound,
} from "../stand-in/index.ts";
import { readOrchestrations, type BlockView } from "./index.ts";

const top = "frontend/orchestrations/";

async function read() {
  const { studio } = await openStandIn({
    document: orchestrationsGame,
    world: orchestrationsWorld,
  });
  const state = studio.document.read();
  return {
    state,
    ...readOrchestrations(state, standInRound.session),
  };
}

function rows(blocks: readonly BlockView[], depth = 0): string[] {
  return blocks.flatMap((block) => [
    "  ".repeat(depth) +
      block.words
        .map((word) => ("verb" in word ? word.verb : word.code))
        .join(" ") +
      (block.then ? ` | ${block.then}` : ""),
    ...block.branches.flatMap((branch) => [
      ...(branch.label ? [`${"  ".repeat(depth + 1)}[${branch.label}]`] : []),
      ...rows(branch.blocks, depth + 1),
    ]),
  ]);
}

it("writes every kind of block in words from the data", async () => {
  const { byAt, state } = await read();
  expect(state.reading.errors).toEqual([]);
  const everything = byAt.get(top + "everything");
  expect(rows(everything?.blocks ?? [])).toMatchInlineSnapshot(`
    [
      "if shown.count > 0",
      "  [then]",
      "  first of | the first to finish wins, the rest are cancelled",
      "    [branch 1]",
      "    for each win in claimed",
      "      together | go on when all have finished",
      "        [branch 1]",
      "        call drum.spin(2, $2.50, "Line win") | wait for spun",
      "        [branch 2]",
      "        call show.clear() | continue",
      "        wait 250 ms",
      "    [branch 2]",
      "    wait for drum.pressed",
      "  [else]",
      "  in order | one after another",
      "    set shown.count to claimed.count",
      "    run Count once more",
    ]
  `);
  expect(everything?.count).toBe(11);
});

it("says what starts each, its phase, claims, modes and group", async () => {
  const { byAt } = await read();
  const facts = [...byAt.values()].map((view) => ({
    ...view,
    blocks: view.blocks.length,
  }));
  expect(facts).toMatchInlineSnapshot(`
    [
      {
        "at": "frontend/orchestrations/everything",
        "blocks": 1,
        "claims": [
          "round completed",
        ],
        "count": 11,
        "mode": "Base game",
        "nothing": false,
        "overridden": false,
        "phase": "before",
        "start": {
          "on": "round started",
          "round": true,
        },
        "title": "Everything at once",
      },
      {
        "at": "frontend/orchestrations/helper",
        "blocks": 1,
        "claims": [],
        "count": 1,
        "nothing": false,
        "overridden": false,
        "title": "Count once more",
      },
      {
        "at": "frontend/orchestrations/completed",
        "blocks": 0,
        "claims": [],
        "count": 0,
        "mode": "Base game",
        "nothing": true,
        "overridden": false,
        "start": {
          "on": "round completed",
          "round": true,
        },
        "title": "Round completed",
      },
      {
        "at": "frontend/orchestrations/drawn",
        "blocks": 0,
        "claims": [],
        "count": 0,
        "nothing": true,
        "overridden": false,
        "start": {
          "on": "stop drawn",
          "round": true,
        },
        "title": "Stops drawn",
      },
      {
        "at": "frontend/orchestrations/press",
        "blocks": 1,
        "claims": [],
        "count": 1,
        "nothing": false,
        "overridden": false,
        "phase": "after",
        "start": {
          "on": "drum.pressed",
          "round": false,
        },
        "title": "Spin when pressed",
      },
      {
        "at": "frontend/children/show/orchestrations/clearAll",
        "blocks": 1,
        "claims": [],
        "count": 1,
        "group": "Show",
        "nothing": false,
        "overridden": false,
        "start": {
          "on": "clear()",
          "round": false,
        },
        "title": "Clear everything",
      },
      {
        "at": "frontend/children/show/orchestrations/settle",
        "blocks": 1,
        "claims": [],
        "count": 1,
        "group": "Show",
        "nothing": false,
        "overridden": true,
        "start": {
          "on": "drum.spun",
          "round": false,
        },
        "title": "Settle the drum at once",
      },
    ]
  `);
});

it("finds a block by its place, with what its panel shows", async () => {
  const { blocks } = await read();
  const spin = [...blocks.values()].find(
    ({ block }) =>
      block.detail.kind === "call" && block.detail.signature.startsWith("spin"),
  );
  expect(spin?.orchestration.title).toBe("Everything at once");
  expect(spin?.block.at).toBe(top + "everything/do/0/then/0/do/0/do/0/do/0");
  expect(spin?.block.detail).toMatchObject({
    target: { name: "drum", kind: "module", title: "Drum" },
    signature: "spin(speed, bet, word)",
    args: '2, $2.50, "Line win"',
    named: 'speed: 2, bet: $2.50, word: "Line win"',
    finishes: "spun",
    wait: true,
  });
});

it("is worked out once for each reading", async () => {
  const { state } = await read();
  expect(readOrchestrations(state)).toBe(readOrchestrations(state));
});
