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
  });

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
  });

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
});
