import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuiltScene } from "@slotbench/scene";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { clock } from "mechanaria-engine-core/systems/clock";
import {
  stage,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";
import { readScene } from "mechanaria-engine-frontend/scene";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import {
  checkCelebration,
  type CelebrationCheckInput,
} from "../src/check-celebration.ts";

const gamesRoot = join(
  import.meta.dirname,
  "../../../../libs/mechanaria/games",
);

const withGame = (
  base: CelebrationCheckInput,
  mutate: (game: Record<string, unknown>) => void,
): CelebrationCheckInput => {
  const clone = JSON.parse(JSON.stringify(base.game)) as Record<
    string,
    unknown
  >;
  mutate(clone);
  return { ...base, game: mustPass("Mutated game", checkGame(clone)) };
};

describe("celebration check across all games", async () => {
  const entries = await readdir(gamesRoot, { withFileTypes: true });
  const gameFolders = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  it.each(gameFolders)("%s celebrates only what is won", async (name) => {
    const folder = await readGameFolder(join(gamesRoot, name));
    const problems = await checkCelebration(folder);
    expect(problems).toEqual([]);
  });

  it("checks a newly added game folder without naming it anywhere", async () => {
    const temp = await mkdtemp(join(tmpdir(), "celebration-extra-"));
    try {
      const target = join(temp, "extra-game");
      await Promise.all(
        ["game.json", "scene", "assets", "math"].map((part) =>
          cp(join(gamesRoot, "pocket-lines", part), join(target, part), {
            recursive: true,
          }),
        ),
      );
      const folder = await readGameFolder(target);
      expect(await checkCelebration(folder)).toEqual([]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("passes when scene, children, and all element names are renamed (B.5)", async () => {
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));
    const rawScene = await readFile(
      join(gamesRoot, "sample-six/scene/scene.json"),
      "utf8",
    );
    const renames: readonly (readonly [string, string])[] = [
      ["pocket-table", "garden-stage"],
      ["win-outlines", "pay-frames"],
      ["win-value", "payout-digits"],
      ["balance-value", "wallet-digits"],
      ["reel-cells", "spinner-slots"],
      ["reel-area", "spinner-box"],
      ["spin-button", "go-btn"],
      ["spin-face", "go-face"],
      ["bet-minus", "stake-down"],
      ["bet-minus-face", "stake-down-face"],
      ["bet-plus", "stake-up"],
      ["bet-plus-face", "stake-up-face"],
      ["win-readout", "payout-panel"],
      ["balance-readout", "wallet-panel"],
      ["bet-readout", "stake-panel"],
    ];
    let sceneText = rawScene;
    let gameText = JSON.stringify(sample.game);
    for (const [from, to] of renames) {
      sceneText = sceneText.replaceAll(`"${from}"`, `"${to}"`);
      gameText = gameText.replaceAll(`"${from}"`, `"${to}"`);
    }
    const renamedGame = JSON.parse(gameText) as {
      frontend: { children: Record<string, unknown> };
    };
    renamedGame.frontend.children["controls"] =
      renamedGame.frontend.children["hud"];
    delete renamedGame.frontend.children["hud"];
    renamedGame.frontend.children["payouts"] =
      renamedGame.frontend.children["winPresentation"];
    delete renamedGame.frontend.children["winPresentation"];
    renamedGame.frontend.children["spinners"] =
      renamedGame.frontend.children["reelSet"];
    delete renamedGame.frontend.children["reelSet"];

    const parsedScene = readScene(BuiltScene.parse(JSON.parse(sceneText)));
    const problems = await checkCelebration({
      ...sample,
      scene: parsedScene,
      game: mustPass("Renamed game", checkGame(renamedGame)),
    });
    expect(problems).toEqual([]);
  });

  it("catches broken stars, swapped-condition special-win sign, and an empty game", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));

    // 1. Broken stars in Pocket Lines
    const starProblems = await checkCelebration(
      withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          orchestrations: Record<string, { do: { then?: unknown[] }[] }>;
        };
        const orch = fe.orchestrations["winSparkle"]!;
        orch.do = (orch.do[0]?.then ?? []) as { then?: unknown[] }[];
      }),
    );
    expect(starProblems.some((p) => p.includes("win-sparkle"))).toBe(true);

    // 2. Broken special-win sign in Sample Six with reversed condition sides & renamed item variable (B.3)
    const featureProblems = await checkCelebration(
      withGame(sample, (g) => {
        const fe = g["frontend"] as {
          orchestrations: Record<string, { do: { then?: unknown[] }[] }>;
        };
        const orig = fe.orchestrations["announceFeature"]!;
        const text = JSON.stringify(orig.do[0]?.then ?? [])
          .replaceAll('"win"', '"cand"')
          .replaceAll('"win.', '"cand.')
          .replace(
            '{"left":{"from":"cand.ruleId"},"is":"equal","right":{"value":"feature"}}',
            '{"left":{"value":"feature"},"is":"equal","right":{"from":"cand.ruleId"}}',
          );
        orig.do = JSON.parse(text) as { then?: unknown[] }[];
      }),
    );
    expect(featureProblems.some((p) => p.includes("special-win"))).toBe(true);

    // 3. Empty game that starts nothing
    const emptyProblems = await checkCelebration(
      withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        delete fe.children["winPresentation"];
        fe.orchestrations = {
          takeLastBet: fe.orchestrations["takeLastBet"],
          drawn: fe.orchestrations["drawn"],
          roundCompleted: fe.orchestrations["roundCompleted"],
        };
      }),
    );
    expect(emptyProblems.some((p) => p.includes("No plain win box"))).toBe(
      true,
    );
    expect(emptyProblems.some((p) => p.includes("was never shown"))).toBe(true);
  }, 20_000);

  it("catches a late flourish 900 ms after reels rest (B.1)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as {
            orchestrations: Record<string, unknown>;
          }
        ).orchestrations;
        orchs["lateFlourish"] = {
          title: "Late flourish",
          on: { round: "round-completed" },
          phase: "after",
          do: [
            { block: "wait-for-time", ms: 900 },
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "above",
                right: { value: "0" },
              },
              then: [
                {
                  block: "call",
                  target: "stage",
                  trigger: "playSceneClip",
                  wait: false,
                  with: {
                    scene: { value: "pocket-table" },
                    clip: { value: "win-flourish" },
                  },
                },
              ],
            },
          ],
        };
      }),
    );
    expect(problems.some((p) => p.includes("win-flourish"))).toBe(true);
  });

  it("catches a sound that plays only in the losing round (B.2)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as {
            orchestrations: Record<string, unknown>;
          }
        ).orchestrations;
        orchs["lossSound"] = {
          title: "Loss-only sound",
          on: { round: "win-rules-evaluated" },
          phase: "after",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "equal",
                right: { value: "0" },
              },
              then: [
                {
                  block: "call",
                  target: "audio",
                  trigger: "play",
                  wait: false,
                  with: { sound: { value: "line-win" } },
                },
              ],
            },
          ],
        };
      }),
    );
    expect(problems.some((p) => p.includes("line-win"))).toBe(true);
  });

  it("catches a special sound on low-1 in Sample Six (B.3)", async () => {
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));
    const problems = await checkCelebration(
      withGame(sample, (g) => {
        const orchs = (
          g["frontend"] as {
            orchestrations: Record<string, unknown>;
          }
        ).orchestrations;
        orchs["lowOneSound"] = {
          title: "Sound on low-1 win",
          on: { round: "win-rules-evaluated" },
          phase: "after",
          do: [
            {
              block: "for-each",
              item: "win",
              in: { from: "event.payload.candidates" },
              do: [
                {
                  block: "if",
                  condition: {
                    left: { from: "win.symbolId" },
                    is: "equal",
                    right: { value: "low-1" },
                  },
                  then: [
                    {
                      block: "call",
                      target: "audio",
                      trigger: "play",
                      wait: false,
                      with: { sound: { value: "special-win" } },
                    },
                  ],
                },
              ],
            },
          ],
        };
      }),
    );
    expect(problems.some((p) => p.includes("special-win"))).toBe(true);
  });

  it("catches spin button fading to an unseen opacity (B.4)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as {
            orchestrations: Record<string, unknown>;
          }
        ).orchestrations;
        orchs["fadeSpin"] = {
          title: "Fade spin button on quiet return",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "above",
                right: { value: "0" },
              },
              then: [
                {
                  block: "call",
                  target: "stage",
                  trigger: "fade",
                  with: {
                    element: {
                      value: { scene: "pocket-table", element: "spin-face" },
                    },
                    to: { value: 0.1 },
                  },
                },
              ],
            },
          ],
        };
      }),
    );
    expect(problems.some((p) => p.includes("spin-face"))).toBe(true);
  });

  it("catches a quiet round that lasts 1,500 ms (B.6)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as {
            orchestrations: Record<string, unknown>;
          }
        ).orchestrations;
        orchs["slowQuiet"] = {
          title: "Hold quiet round too long",
          on: { round: "award-applied" },
          do: [{ block: "wait-for-time", ms: 900 }],
        };
      }),
    );
    expect(problems.some((p) => /time|ms|duration|1500|14/i.test(p))).toBe(
      true,
    );
  });

  it("catches gradient/additive/shadow box, extra shape on drawn element, lifted symbol, and clip on different symbol/cell (B.4)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));

    // Custom test module that can inject each B.4 fault cleanly
    const makeFaultModule = (
      mode: "fancy-box" | "extra-shape" | "lifted-symbol" | "other-cell-clip",
    ) =>
      defineModule(
        {
          name: "mechanaria-fault-probe-frontend",
          version: "0.1.0",
          title: "Fault probe",
          about: "Injects one visual fault for testing checkCelebration.",
          settings: {},
          triggers: {
            onLoss: { finishes: "done" },
            onQuiet: { finishes: "done" },
          },
          events: { done: {} },
          reads: {},
          references: {
            root: { kind: "element", title: "Target" },
            reels: { kind: "element", title: "Reels", part: "reels" },
          },
          fields: {},
          orchestrations: {},
        },
        (ctx, desc) => {
          const st = ctx.system(stage);
          const el = st.element(ctx.references["root"]);
          const reelsEl = st.element(ctx.references["reels"]);
          const drawing = el?.attachDrawing();
          const baseShape: Shape = {
            shape: "rectangle",
            x: 0,
            y: 0,
            width: 10,
            height: 10,
            fill: "#112233",
          };
          const timer = ctx.system(clock);
          void timer;
          return createRunning(desc, () => ({
            triggers: {
              onLoss() {
                if (mode === "extra-shape") {
                  drawing?.draw([baseShape]);
                } else if (mode === "other-cell-clip" && reelsEl) {
                  const sym = reelsEl.reel(0).attachSymbol({ x: 0, y: 0 }, 0);
                  sym.show("cherry");
                  void sym.playClip("land");
                }
              },
              onQuiet() {
                if (mode === "fancy-box") {
                  drawing?.draw([
                    {
                      shape: "rectangle",
                      x: 0,
                      y: 0,
                      width: 80,
                      height: 80,
                      line: {
                        kind: "linear",
                        x0: 0,
                        y0: 0,
                        x1: 80,
                        y1: 80,
                        stops: [
                          { offset: 0, color: "#fff0aa" },
                          { offset: 1, color: "#ffaa00" },
                        ],
                      },
                      blend: "add",
                      shadow: { color: "#000000", blur: 6 },
                    },
                  ]);
                } else if (mode === "extra-shape") {
                  drawing?.draw([
                    baseShape,
                    {
                      shape: "rectangle",
                      x: 20,
                      y: 0,
                      width: 10,
                      height: 10,
                      fill: "#ff0000",
                    },
                  ]);
                } else if (mode === "lifted-symbol" && reelsEl) {
                  const sym = reelsEl.reel(0).attachSymbol({ x: 0, y: 0 }, 0);
                  sym.show("cherry");
                  void sym.playClip("win");
                } else if (mode === "other-cell-clip" && reelsEl) {
                  const sym = reelsEl.reel(1).attachSymbol({ x: 0, y: 0 }, 0);
                  sym.show("lemon");
                  void sym.playClip("land");
                }
              },
            },
          }));
        },
      );

    for (const [mode, targetEl, expectedPattern] of [
      ["fancy-box", "win-outlines", /win-outlines|gradient|add|shadow/i],
      ["extra-shape", "table", /table/i],
      ["lifted-symbol", "table", /lifted|win/i],
      ["other-cell-clip", "table", /land/i],
    ] as const) {
      const mod = makeFaultModule(mode);
      const input = withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        fe.children["probe"] = {
          library: "mechanaria-fault-probe-frontend",
          version: "0.1.0",
          references: {
            root: { scene: "pocket-table", element: targetEl },
            reels: { scene: "pocket-table", element: "reel-cells" },
          },
        };
        fe.orchestrations["runProbe"] = {
          title: "Run probe",
          on: { round: "win-rules-evaluated" },
          phase: "after",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "equal",
                right: { value: "0" },
              },
              then: [{ block: "call", target: "probe", trigger: "onLoss" }],
              else: [{ block: "call", target: "probe", trigger: "onQuiet" }],
            },
          ],
        };
      });
      const problems = await checkCelebration({
        ...input,
        extraLibraries: [mod],
      });
      expect(
        problems.some((p) => expectedPattern.test(p)),
        `${mode}: ${problems.join("\n")}`,
      ).toBe(true);
    }
  }, 20_000);

  it("catches a lifted symbol carried over after a skipped big win into a quiet round or a loss (#908)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const carryoverMod = defineModule(
      {
        name: "mechanaria-carryover-probe-frontend",
        version: "0.1.0",
        title: "Carryover probe",
        about:
          "Leaves a lifted symbol behind on the spin after a celebrated win.",
        settings: {},
        triggers: {
          noteWin: { finishes: "done" },
          leakOnSpin: { finishes: "done" },
        },
        events: { done: {} },
        reads: {},
        references: {
          root: { kind: "element", title: "Target" },
          reels: { kind: "element", title: "Reels", part: "reels" },
        },
        fields: {},
        orchestrations: {},
      },
      (ctx, desc) => {
        const st = ctx.system(stage);
        const clk = ctx.system(clock);
        const reelsEl = st.element(ctx.references["reels"]);
        let sawCelebrated = false;
        return createRunning(desc, () => ({
          triggers: {
            noteWin() {
              sawCelebrated = true;
            },
            leakOnSpin() {
              if (!sawCelebrated || !reelsEl) return;
              sawCelebrated = false;
              clk.after(48, () => {
                const sym = reelsEl.reel(0).attachSymbol({ x: 0, y: 0 }, 0);
                sym.show("cherry");
                void sym.playClip("win");
              });
            },
          },
        }));
      },
    );
    const input = withGame(pocket, (g) => {
      const fe = g["frontend"] as {
        children: Record<string, unknown>;
        orchestrations: Record<string, unknown>;
      };
      fe.children["carry"] = {
        library: "mechanaria-carryover-probe-frontend",
        version: "0.1.0",
        references: {
          root: { scene: "pocket-table", element: "table" },
          reels: { scene: "pocket-table", element: "reel-cells" },
        },
      };
      fe.orchestrations["rememberBig"] = {
        title: "Remember celebrated win",
        on: { round: "win-rules-evaluated" },
        phase: "after",
        do: [
          {
            block: "if",
            condition: {
              left: { from: "settled.celebrates" },
              is: "equal",
              right: { value: true },
            },
            then: [{ block: "call", target: "carry", trigger: "noteWin" }],
          },
        ],
      };
      fe.orchestrations["leakAfterSkip"] = {
        title: "Leak lifted symbol on next spin",
        on: { round: "grid-revealed" },
        phase: "before",
        do: [{ block: "call", target: "carry", trigger: "leakOnSpin" }],
      };
    });
    const problems = await checkCelebration({
      ...input,
      extraLibraries: [carryoverMod],
    });
    expect(
      problems.some(
        (p) =>
          p.includes("after-skipped-big-win quiet") &&
          /lifted.*lingered/i.test(p),
      ),
      problems.join("\n"),
    ).toBe(true);
    expect(
      problems.some(
        (p) =>
          p.includes("after-skipped-big-win loss") &&
          /lifted.*lingered/i.test(p),
      ),
      problems.join("\n"),
    ).toBe(true);
  });

  it("catches a special sound only on line caret of Sample Six (round 105)", async () => {
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));
    const problems = await checkCelebration(
      withGame(sample, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        orchs["caretSound"] = {
          title: "Sound on caret line only",
          on: { round: "win-rules-evaluated" },
          phase: "after",
          do: [
            {
              block: "for-each",
              item: "win",
              in: { from: "event.payload.candidates" },
              do: [
                {
                  block: "if",
                  condition: {
                    left: { from: "win.lineId" },
                    is: "equal",
                    right: { value: "caret" },
                  },
                  then: [
                    {
                      block: "call",
                      target: "audio",
                      trigger: "play",
                      wait: false,
                      with: { sound: { value: "special-win" } },
                    },
                  ],
                },
              ],
            },
          ],
        };
      }),
    );
    expect(
      problems.some((p) => p.includes("special-win")),
      problems.join("\n"),
    ).toBe(true);
  });

  it("catches a sound at the stop of the last reel when settled.win > 0", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        orchs["lastReelStopSound"] = {
          title: "Play sound when last reel stops on a win",
          on: { target: "reelSet", event: "reelStopped" },
          do: [
            {
              block: "if",
              condition: {
                left: { from: "event.reel" },
                is: "equal",
                right: { value: 4 },
              },
              then: [
                {
                  block: "if",
                  condition: {
                    left: { from: "settled.win" },
                    is: "above",
                    right: { value: "0" },
                  },
                  then: [
                    {
                      block: "call",
                      target: "audio",
                      trigger: "play",
                      wait: false,
                      with: { sound: { value: "line-win" } },
                    },
                  ],
                },
              ],
            },
          ],
        };
      }),
    );
    expect(
      problems.some((p) => p.includes("line-win")),
      problems.join("\n"),
    ).toBe(true);
  });

  it("catches reel bounce, extra symbol/text/drawing on a reel, and scene taken off stage for 120 ms", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const makeReelFault = (
      mode: "reel-bounce" | "reel-symbol" | "reel-text" | "reel-drawing",
    ) =>
      defineModule(
        {
          name: "mechanaria-reel-fault-frontend",
          version: "0.1.0",
          title: "Reel fault",
          about: "Injects one reel-level fault for testing checkCelebration.",
          settings: {},
          triggers: { triggerFault: { finishes: "done" } },
          events: { done: {} },
          reads: {},
          references: {
            root: { kind: "element", title: "Target" },
            reels: { kind: "element", title: "Reels", part: "reels" },
          },
          fields: {},
          orchestrations: {},
        },
        (ctx, desc) => {
          const st = ctx.system(stage);
          const reelsEl = st.element(ctx.references["reels"]);
          return createRunning(desc, () => ({
            triggers: {
              triggerFault() {
                if (!reelsEl) return;
                const reel0 = reelsEl.reel(0);
                if (mode === "reel-bounce") {
                  reel0.move(0, -30);
                } else if (mode === "reel-symbol") {
                  const sym = reel0.attachSymbol({ x: 5, y: 5 });
                  sym.show("cherry");
                } else if (mode === "reel-text") {
                  const txt = reel0.attachText({ size: 16, color: "#ffffff" });
                  txt.write("BONUS");
                } else {
                  const dr = reel0.attachDrawing();
                  dr.draw([
                    {
                      shape: "rectangle",
                      x: 0,
                      y: 0,
                      width: 20,
                      height: 20,
                      fill: "#ffffff",
                    },
                  ]);
                }
              },
            },
          }));
        },
      );

    for (const [mode, pattern] of [
      ["reel-bounce", /reel/i],
      ["reel-symbol", /reel/i],
      ["reel-text", /reel/i],
      ["reel-drawing", /reel/i],
    ] as const) {
      const mod = makeReelFault(mode);
      const input = withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        fe.children["reelFault"] = {
          library: "mechanaria-reel-fault-frontend",
          version: "0.1.0",
          references: {
            root: { scene: "pocket-table", element: "table" },
            reels: { scene: "pocket-table", element: "reel-cells" },
          },
        };
        fe.orchestrations["runReelFault"] = {
          title: "Run reel fault",
          on: { round: "win-rules-evaluated" },
          phase: "after",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "above",
                right: { value: "0" },
              },
              then: [
                {
                  block: "call",
                  target: "reelFault",
                  trigger: "triggerFault",
                },
              ],
            },
          ],
        };
      });
      const problems = await checkCelebration({
        ...input,
        extraLibraries: [mod],
      });
      expect(
        problems.some((p) => pattern.test(p)),
        `${mode}: ${problems.join("\n")}`,
      ).toBe(true);
    }

    // Scene taken off stage for 120 ms during a quiet return
    const sceneAwayProblems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        orchs["hideSceneBriefly"] = {
          title: "Take scene off stage for 120 ms",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "above",
                right: { value: "0" },
              },
              then: [
                {
                  block: "call",
                  target: "stage",
                  trigger: "takeOff",
                  with: { scene: { value: "pocket-table" } },
                },
                { block: "wait-for-time", ms: 120 },
                {
                  block: "call",
                  target: "stage",
                  trigger: "bringOn",
                  with: { scene: { value: "pocket-table" } },
                },
              ],
            },
          ],
        };
      }),
    );
    expect(
      sceneAwayProblems.some((p) => /scene|onStage|pocket-table/i.test(p)),
      sceneAwayProblems.join("\n"),
    ).toBe(true);
  }, 20_000);

  it("catches a 420x190 box with a 24 px line that alternates red and green", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const badBoxMod = defineModule(
      {
        name: "mechanaria-bad-box-frontend",
        version: "0.1.0",
        title: "Bad box",
        about: "Draws an oversized alternating red/green box on win-outlines.",
        settings: {},
        triggers: { drawBadBox: { finishes: "done" } },
        events: { done: {} },
        reads: {},
        references: { root: { kind: "element", title: "Outlines" } },
        fields: {},
        orchestrations: {},
      },
      (ctx, desc) => {
        const st = ctx.system(stage);
        const clk = ctx.system(clock);
        const el = st.element(ctx.references["root"]);
        const drawing = el?.attachDrawing();
        let stopFrames: (() => void) | undefined;
        return createRunning(desc, () => ({
          triggers: {
            drawBadBox() {
              stopFrames?.();
              let tick = 0;
              stopFrames = clk.eachFrame(() => {
                tick++;
                drawing?.draw([
                  {
                    shape: "rectangle",
                    x: -210,
                    y: -95,
                    width: 420,
                    height: 190,
                    line: tick % 2 === 0 ? "#ff0000" : "#00ff00",
                    lineWidth: 24,
                  },
                ]);
              });
            },
          },
          snap() {
            stopFrames?.();
            stopFrames = undefined;
            drawing?.draw([]);
          },
        }));
      },
    );
    const input = withGame(pocket, (g) => {
      const fe = g["frontend"] as {
        children: Record<string, unknown>;
        orchestrations: Record<string, unknown>;
      };
      fe.children["badBox"] = {
        library: "mechanaria-bad-box-frontend",
        version: "0.1.0",
        references: {
          root: { scene: "pocket-table", element: "win-outlines" },
        },
      };
      fe.orchestrations["runBadBox"] = {
        title: "Draw bad box",
        on: { round: "win-rules-evaluated" },
        phase: "before",
        do: [
          {
            block: "if",
            condition: {
              left: { from: "settled.win" },
              is: "above",
              right: { value: "0" },
            },
            then: [{ block: "call", target: "badBox", trigger: "drawBadBox" }],
          },
        ],
      };
    });
    const problems = await checkCelebration({
      ...input,
      extraLibraries: [badBoxMod],
    });
    expect(
      problems.some((p) => /win-outlines|box|cell|color|size/i.test(p)),
      problems.join("\n"),
    ).toBe(true);
  });

  it('catches "WIN!" beside the balance, 1.35 scale in both rounds, and amount before the boxes', async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const makeReadoutFault = (mode: "balance-win" | "scale-both") =>
      defineModule(
        {
          name: "mechanaria-readout-fault-frontend",
          version: "0.1.0",
          title: "Readout fault",
          about: "Injects readout faults for testing checkCelebration.",
          settings: {},
          triggers: {
            onStart: { finishes: "done" },
            onQuiet: { finishes: "done" },
          },
          events: { done: {} },
          reads: {},
          references: { root: { kind: "element", title: "Target" } },
          fields: {},
          orchestrations: {},
        },
        (ctx, desc) => {
          const st = ctx.system(stage);
          const el = st.element(ctx.references["root"]);
          // For scale-both, attach the text node at creation (part of restSnapshot with scale 1)
          // and then scale that SAME node to 1.35 in BOTH loss and quiet rounds so attachment count
          // matches rest and quiet===loss, forcing comparison against rest scale.
          const ownText =
            mode === "scale-both"
              ? el?.attachText({ size: 22, color: "#ffffff" })
              : undefined;
          return createRunning(desc, () => ({
            triggers: {
              onStart() {
                if (mode === "scale-both" && ownText) {
                  ownText.scale(1.35);
                  ownText.write("");
                }
              },
              onQuiet() {
                if (!el) return;
                if (mode === "balance-win") {
                  const t = el.attachText({ size: 18, color: "#ffd34d" });
                  t.write("WIN!");
                }
              },
            },
          }));
        },
      );

    for (const [mode, targetEl, pattern] of [
      ["balance-win", "balance-value", /balance-value|balance|WIN!/i],
      ["scale-both", "win-value", /scale.*1\.35/i],
    ] as const) {
      const mod = makeReadoutFault(mode);
      const input = withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        fe.children["readoutFault"] = {
          library: "mechanaria-readout-fault-frontend",
          version: "0.1.0",
          references: {
            root: { scene: "pocket-table", element: targetEl },
          },
        };
        fe.orchestrations["runReadoutFault"] = {
          title: "Run readout fault",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: [
            { block: "call", target: "readoutFault", trigger: "onStart" },
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "above",
                right: { value: "0" },
              },
              then: [
                { block: "call", target: "readoutFault", trigger: "onQuiet" },
              ],
            },
          ],
        };
      });
      const problems = await checkCelebration({
        ...input,
        extraLibraries: [mod],
      });
      expect(
        problems.some((p) => pattern.test(p)),
        `${mode}: ${problems.join("\n")}`,
      ).toBe(true);
    }

    // Amount shown on the real counter text BEFORE the 600 ms boxes finish
    const earlyAmountProblems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        orchs["showAmountBeforeBoxes"] = {
          title: "Show win amount before the boxes",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "above",
                right: { value: "0" },
              },
              then: [
                {
                  block: "call",
                  target: "winPresentation.counter",
                  trigger: "countTo",
                  with: { amount: { from: "settled.win" } },
                },
              ],
            },
          ],
        };
      }),
    );
    expect(
      earlyAmountProblems.some((p) => /win-value|before|early|box/i.test(p)),
      earlyAmountProblems.join("\n"),
    ).toBe(true);
  }, 20_000);

  it("catches a single line taking 1,500 ms or 100 ms from the game's own settings", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    for (const [label, timeMs, maxTimeMs] of [
      ["1500ms", 1500, 1500],
      ["100ms", 100, 1200],
    ] as const) {
      const problems = await checkCelebration(
        withGame(pocket, (g) => {
          const children = (
            g["frontend"] as {
              children: Record<string, { settings?: Record<string, unknown> }>;
            }
          ).children;
          const wp = children["winPresentation"]!;
          wp.settings = {
            ...wp.settings,
            "highlight.time": timeMs,
            "highlight.maxTime": maxTimeMs,
          };
        }),
      );
      expect(
        problems.some((p) => /duration|time|ms|600/i.test(p)),
        `${label}: ${problems.join("\n")}`,
      ).toBe(true);
    }
  });

  it("catches a plain box that pulses 1, 0.8, 1 while standing", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const pulsingBoxMod = defineModule(
      {
        name: "mechanaria-pulsing-box-frontend",
        version: "0.1.0",
        title: "Pulsing plain box",
        about:
          "Draws a plain box whose opacity dips 1 -> 0.8 -> 1 while standing.",
        settings: {},
        triggers: {
          showPulsing: {
            finishes: "done",
            with: { positions: { type: "data" } },
          },
          clear: { finishes: "done" },
        },
        events: { done: {} },
        reads: {},
        references: { root: { kind: "element", title: "Outlines" } },
        fields: {},
        orchestrations: {},
      },
      (ctx, desc) => {
        const st = ctx.system(stage);
        const clk = ctx.system(clock);
        const el = st.element(ctx.references["root"]);
        const drawing = el?.attachDrawing();
        let stopFrames: (() => void) | undefined;
        return createRunning(desc, () => ({
          triggers: {
            showPulsing(data) {
              stopFrames?.();
              const raw =
                (data["positions"] as [number, number][] | undefined) ?? [];
              const start = clk.now();
              const drawAt = (opacity: number) => {
                if (!el || !drawing) return;
                const shapes = raw.flatMap(([reel, row]) => {
                  const cell = el.grid.cells[reel]?.[row];
                  if (!cell) return [];
                  const lw = Math.min(cell.width, cell.height) * 0.05;
                  return [
                    {
                      shape: "rectangle" as const,
                      x: cell.x + lw,
                      y: cell.y + lw,
                      width: cell.width - 2 * lw,
                      height: cell.height - 2 * lw,
                      corner: 2 * lw,
                      line: "#ffd34d",
                      lineWidth: lw,
                      opacity,
                    },
                  ];
                });
                drawing.draw(shapes);
              };
              drawAt(1);
              return new Promise<void>((resolve) => {
                stopFrames = clk.eachFrame((now) => {
                  const elapsed = now - start;
                  if (elapsed >= 600) {
                    stopFrames?.();
                    stopFrames = undefined;
                    drawing?.draw([]);
                    resolve();
                    return;
                  }
                  const op = elapsed >= 200 && elapsed < 400 ? 0.8 : 1;
                  drawAt(op);
                });
              });
            },
            clear() {
              stopFrames?.();
              stopFrames = undefined;
              drawing?.draw([]);
            },
          },
          snap() {
            stopFrames?.();
            stopFrames = undefined;
            drawing?.draw([]);
          },
        }));
      },
    );

    const input = withGame(pocket, (g) => {
      const fe = g["frontend"] as {
        children: Record<string, unknown>;
        orchestrations: Record<string, unknown>;
      };
      // Replace winPresentation group with an idle highlight (so win-outlines is still recognized),
      // the real counter, and our pulsing plain box module on the single-line quiet win.
      delete fe.children["winPresentation"];
      fe.children["idleHighlight"] = {
        library: "mechanaria-win-highlight-frontend",
        version: "0.1.0",
        settings: {
          time: 600,
          maxTime: 1200,
          mediumLimit: 3,
          bigLimit: 5,
          strength: 1,
        },
        references: {
          root: { scene: "pocket-table", element: "reel-area" },
          cells: { scene: "pocket-table", element: "win-outlines" },
          glow: { scene: "pocket-table", element: "table" },
          sound: { sound: "line-win" },
        },
      };
      fe.children["winCounter"] = {
        library: "mechanaria-counter-frontend",
        version: "0.1.0",
        settings: {
          mediumLimit: 3,
          bigLimit: 5,
        },
        references: {
          root: { scene: "pocket-table", element: "win-readout" },
          tick: { sound: "count-up-tick" },
        },
      };
      fe.children["pulsingBox"] = {
        library: "mechanaria-pulsing-box-frontend",
        version: "0.1.0",
        references: {
          root: { scene: "pocket-table", element: "win-outlines" },
        },
      };
      // Keep only non-winPresentation orchestrations, then wire pulsingBox + winCounter cleanly.
      delete fe.orchestrations["winSparkle"];
      delete fe.orchestrations["winFlourish"];
      delete fe.orchestrations["chimeOnFlourish"];
      fe.orchestrations["resetWinCounter"] = {
        title: "Reset counter on round start",
        on: { round: "round-started" },
        phase: "before",
        do: [
          { block: "call", target: "pulsingBox", trigger: "clear" },
          { block: "call", target: "winCounter", trigger: "reset" },
        ],
      };
      fe.orchestrations["presentPulsingQuiet"] = {
        title: "Present pulsing plain box then show amount",
        on: { round: "win-rules-evaluated" },
        phase: "after",
        do: [
          {
            block: "for-each",
            item: "win",
            in: { from: "event.payload.candidates" },
            do: [
              {
                block: "if",
                condition: {
                  left: { from: "win.disposition" },
                  is: "equal",
                  right: { value: "accepted" },
                },
                then: [
                  {
                    block: "call",
                    target: "pulsingBox",
                    trigger: "showPulsing",
                    with: { positions: { from: "win.positions" } },
                  },
                ],
              },
            ],
          },
          {
            block: "if",
            condition: {
              left: { from: "settled.win" },
              is: "above",
              right: { value: "0" },
            },
            then: [
              {
                block: "call",
                target: "winCounter",
                trigger: "countTo",
                with: { amount: { from: "settled.win" } },
              },
            ],
          },
        ],
      };
    });

    const problems = await checkCelebration({
      ...input,
      extraLibraries: [pulsingBoxMod],
    });
    expect(
      problems.some((p) => /pulsed.*standing/i.test(p)),
      problems.join("\n"),
    ).toBe(true);
  });
});
