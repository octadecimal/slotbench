import {
  cp,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BuiltScene } from "@slotbench/scene";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type ReelPart,
  type Shape,
  type StageElement,
  type SymbolNode,
} from "mechanaria-engine-core/systems/frontend/stage";
import { readScene } from "mechanaria-engine-frontend/scene";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it, vi } from "vitest";
import {
  checkCelebration,
  type CelebrationCheckInput,
} from "../src/check-celebration.ts";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";
import { registry } from "../src/registry.ts";
import { checkRecordedRound } from "mechanaria-engine-core/wire";
import { winHighlight } from "mechanaria-win-highlight-frontend";
import { symbols } from "mechanaria-symbols-frontend";

// The check plays many rounds, which takes a slow machine a while.
vi.setConfig({ testTimeout: 90_000 });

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

  it("sample-six with wins.style symbols celebrates only what is won", async () => {
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));
    const symbolsSample = withGame(sample, (game) => {
      const fe = game["frontend"] as {
        children: {
          winPresentation: { settings: Record<string, unknown> };
        };
      };
      fe.children.winPresentation.settings["highlight.style"] = "symbols";
    });
    expect(await checkCelebration(symbolsSample)).toEqual([]);
  });

  /** The game, asking for the amount alone in a round that pays at most its bet. */
  const amountOnly = async (name: string) =>
    withGame(await readGameFolder(join(gamesRoot, name)), (game) => {
      const fe = game["frontend"] as {
        children: {
          winPresentation: { settings: Record<string, unknown> };
        };
      };
      fe.children.winPresentation.settings["highlight.quiet"] = "amount";
    });

  it.each(["pocket-lines", "sample-six", "opening-six"])(
    "%s with wins.quiet amount celebrates only what is won, and marks no cell",
    async (name) => {
      expect(await checkCelebration(await amountOnly(name))).toEqual([]);
    },
  );

  /** `opening-six` with these two choices for the win highlight. */
  const opening = async (style: string, quiet: string) =>
    withGame(await readGameFolder(join(gamesRoot, "opening-six")), (game) => {
      const fe = game["frontend"] as {
        children: {
          winPresentation: { settings: Record<string, unknown> };
        };
      };
      const { settings } = fe.children.winPresentation;
      settings["highlight.style"] = style;
      settings["highlight.quiet"] = quiet;
    });

  it("opening-six with wins.quiet amount and symbols shows an opening up to the bet plainly", async () => {
    expect(await checkCelebration(await opening("symbols", "amount"))).toEqual(
      [],
    );
  });

  it.each(
    ["boxes", "symbols"].flatMap((style) =>
      ["one-open", "two-open"].map((name) => [name, style] as const),
    ),
  )(
    "shows the win of %s through its open reel with %s the same with both words",
    async (name, style) => {
      /** The whole stage at every step, from the press until 2 s after the round. */
      const play = async (quiet: string) => {
        const folder = await opening(style, quiet);
        const round = folder.rounds.get(name)!;
        const { network, engine, input, stage, clock, failures, read } =
          openHeadlessGame({
            game: folder.game,
            scenes: scenesOf({ scene: folder.scene }),
            libraries: registry,
            reelsCellsByScene: new Map([["pocket-table", "reel-cells"]]),
            post: (path, message) => {
              if (path === "/api/session") {
                return Promise.resolve({
                  sessionId: "a".repeat(32),
                  balance: "100000",
                  currency: "EUR",
                  language: "en",
                  rules: {
                    betLevels: ["100"],
                    minimumSpinMs: 0,
                    autoplay: false,
                    quickStop: false,
                    turbo: false,
                  },
                });
              }
              const { requestId } = message as { readonly requestId: string };
              const win = (BigInt(round.total) * 100n) / BigInt(round.wager);
              return Promise.resolve({
                outcome: "settled",
                requestId,
                bet: "100",
                balance: String(100_000n - 100n + win),
                round,
              });
            },
          });
        const steps: unknown[] = [];
        const step = async () => {
          await settleMicrotasks(24);
          steps.push(stage.snapshot());
          clock.advance(16);
        };
        network.start(engine);
        while (read("lifecycle") !== "idle") await step();
        input.press({ scene: "pocket-table", element: "spin-button" });
        for (let i = 0; i < 100 && read("lifecycle") === "idle"; i++)
          await step();
        for (let i = 0; i < 1500 && read("lifecycle") !== "idle"; i++)
          await step();
        expect(read("settled.celebrates")).toBe(true);
        for (let i = 0; i < 125; i++) await step();
        expect(failures).toEqual([]);
        engine.stop();
        return steps;
      };
      const box = await play("box");
      const amount = await play("amount");
      // The round was really played, and its pictures change.
      expect(box.length).toBeGreaterThan(250);
      expect(box.at(-200)).not.toEqual(box[0]);
      expect(amount).toEqual(box);
    },
  );

  it("reports a box in a round up to the bet of a game that shows the amount alone", async () => {
    const input = await amountOnly("sample-six");
    // The highlight as it was: it never heard of the game's choice.
    const create = winHighlight.create.bind(winHighlight);
    const spy = vi.spyOn(winHighlight, "create").mockImplementation((context) =>
      create({
        ...context,
        settings: { ...context.settings, quiet: "box" },
      }),
    );
    try {
      const problems = await checkCelebration(input);
      expect(
        problems.some((problem) =>
          /exact-bet.*A box .*wins\.quiet/.test(problem),
        ),
        problems.join("\n"),
      ).toBe(true);
      expect(
        problems.some((problem) => /longer than a loss/.test(problem)),
        problems.join("\n"),
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it.each(["box", "amount"] as const)(
    "reports two words on one element by name, and still asks for the boxes where one highlight says box (%s first)",
    async (first) => {
      const second = first === "box" ? "amount" : "box";
      const input = withGame(
        await readGameFolder(join(gamesRoot, "sample-six")),
        (game) => {
          const { children } = game["frontend"] as {
            children: Record<string, unknown> & {
              winPresentation: { settings: Record<string, unknown> };
            };
          };
          children.winPresentation.settings["highlight.quiet"] = first;
          // A second highlight on the same cells, which nothing ever calls.
          children["other"] = {
            library: winHighlight.descriptor.name,
            version: winHighlight.descriptor.version,
            settings: { quiet: second },
            references: {
              cells: { scene: "pocket-table", element: "win-outlines" },
            },
          };
        },
      );
      const problems = await checkCelebration(input);
      const contradiction = problems.filter((problem) =>
        /pocket-table\.win-outlines.*"box".*"amount"/.test(problem),
      );
      expect(contradiction, problems.join("\n")).toHaveLength(1);
      const others = problems.filter((p) => !contradiction.includes(p));
      if (first === "box") {
        // Its boxes are the right ones.
        expect(others).toEqual([]);
      } else {
        // Nobody draws the boxes that the other highlight asks for.
        expect(
          others.some((problem) => /No plain win box/.test(problem)),
          others.join("\n"),
        ).toBe(true);
      }
    },
  );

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

  it("catches a win's sound that a loss and the quiet return both play", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: { winPresentation: { settings: Record<string, unknown> } };
          orchestrations: Record<string, unknown>;
        };
        fe.children.winPresentation.settings["highlight.quiet"] = "amount";
        fe.orchestrations["everySound"] = {
          title: "A win sound in every round",
          on: { round: "round-completed" },
          phase: "after",
          do: [
            {
              block: "call",
              target: "audio",
              trigger: "play",
              wait: false,
              with: { sound: { value: "line-win" } },
            },
          ],
        };
      }),
    );
    expect(problems).toContainEqual(
      expect.stringContaining('The win sound "line-win" played'),
    );
  });

  it("knows the stop sound of a fall by the reels' reference, whatever its name", async () => {
    const folder = await readGameFolder(join(gamesRoot, "falling-six"));
    const renamed = structuredClone(folder.game);
    const text = JSON.stringify(renamed).replaceAll('"reel-stop"', '"thud"');
    const game = mustPass("The renamed game", checkGame(JSON.parse(text)));
    expect(await checkCelebration({ ...folder, game })).toEqual([]);
  });

  it("catches a stop sound where no fall is on screen", async () => {
    const folder = await readGameFolder(join(gamesRoot, "falling-six"));
    const strays = defineModule(
      {
        name: "mechanaria-stray-probe-frontend",
        version: "0.1.0",
        title: "Stray probe",
        about: "Plays the stop sound again at the count that follows a fall.",
        settings: {},
        triggers: {
          fell: { finishes: "done" },
          counted: { finishes: "done" },
        },
        events: { done: {} },
        reads: {},
        references: {},
        fields: {},
        orchestrations: {},
      },
      (ctx, desc) => {
        const stray = ctx.system(audio).sound({ sound: "reel-stop" });
        let after = false;
        return createRunning(desc, () => ({
          triggers: {
            fell() {
              after = true;
            },
            counted() {
              if (after) stray?.play();
              after = false;
            },
          },
        }));
      },
    );
    const input = withGame(folder, (g) => {
      const { children, orchestrations } = g["frontend"] as {
        children: Record<string, unknown>;
        orchestrations: Record<string, unknown>;
      };
      children["strays"] = {
        library: "mechanaria-stray-probe-frontend",
        version: "0.1.0",
      };
      for (const [event, trigger] of [
        ["grid-transformed", "fell"],
        ["win-rules-evaluated", "counted"],
      ] as const) {
        orchestrations[trigger] = {
          title: "A stray stop sound",
          on: { round: event },
          phase: "after",
          do: [{ block: "call", target: "strays", trigger }],
        };
      }
    });
    const problems = await checkCelebration({
      ...input,
      extraLibraries: [strays],
    });
    expect(problems).toContainEqual(
      expect.stringContaining("Sound in quiet only: reel-stop"),
    );
  });

  it("catches a cell that a fall leaves faint or away from its place", async () => {
    const folder = await readGameFolder(join(gamesRoot, "falling-six"));
    const leaves = defineModule(
      {
        name: "mechanaria-leftover-probe-frontend",
        version: "0.1.0",
        title: "Leftover probe",
        about: "Leaves a cell faint and another moved after a fall.",
        settings: {},
        triggers: { leave: { finishes: "done" } },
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
        const reels = ctx.system(stage).element(ctx.references["reels"]);
        return createRunning(desc, () => ({
          triggers: {
            leave() {
              reels?.reel(0).fadeSlot(0, 0.5);
              reels?.reel(1).moveSlot(1, 0.2);
            },
          },
        }));
      },
    );
    const input = withGame(folder, (g) => {
      const { children, orchestrations } = g["frontend"] as {
        children: Record<string, unknown>;
        orchestrations: Record<string, unknown>;
      };
      children["leftover"] = {
        library: "mechanaria-leftover-probe-frontend",
        version: "0.1.0",
        references: {
          root: { scene: "pocket-table", element: "reel-cells" },
          reels: { scene: "pocket-table", element: "reel-cells" },
        },
      };
      orchestrations["leaveCells"] = {
        title: "Leave cells behind",
        on: { round: "grid-transformed" },
        phase: "after",
        do: [{ block: "call", target: "leftover", trigger: "leave" }],
      };
    });
    const problems = await checkCelebration({
      ...input,
      extraLibraries: [leaves],
    });
    expect(problems).toContainEqual(expect.stringMatching(/Reel 0.*faint/));
    expect(problems).toContainEqual(expect.stringMatching(/Reel 1.*moved/));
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
      mode:
        | "fancy-box"
        | "extra-shape"
        | "lifted-symbol"
        | "other-cell-clip"
        | "dimmed-symbol"
        | "enlarged-symbol"
        | "lit-symbol",
    ) =>
      defineModule(
        {
          name: "mechanaria-fault-probe-frontend",
          version: "0.1.0",
          title: "Fault probe",
          about: "Injects one visual fault for testing checkCelebration.",
          settings: {},
          triggers: {
            clear: { finishes: "done" },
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
          // The same in the quiet round and in the loss, so no difference gives it away.
          const dimOrEnlarge = () => {
            if (
              mode !== "dimmed-symbol" &&
              mode !== "enlarged-symbol" &&
              mode !== "lit-symbol"
            ) {
              return;
            }
            reelsEl?.setSymbolWin?.({
              sheetOpacity: 0,
              nonWinnerScale: 1,
              ...(mode === "dimmed-symbol" && { othersBrightness: 0.5 }),
              winners:
                mode === "dimmed-symbol"
                  ? []
                  : [
                      {
                        reel: 0,
                        row: 0,
                        brightness: 1,
                        glowOpacity: 0,
                        ...(mode === "enlarged-symbol"
                          ? { scale: 1.1 }
                          : { light: 0.22 }),
                      },
                    ],
            });
          };
          return createRunning(desc, () => ({
            triggers: {
              onLoss() {
                dimOrEnlarge();
                if (mode === "extra-shape") {
                  drawing?.draw([baseShape]);
                } else if (mode === "other-cell-clip" && reelsEl) {
                  const sym = reelsEl.reel(0).attachSymbol({ x: 0, y: 0 }, 0);
                  sym.show("cherry");
                  void sym.playClip("land");
                }
              },
              onQuiet() {
                dimOrEnlarge();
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
      ["dimmed-symbol", "table", /dimmed or enlarged/],
      ["lit-symbol", "table", /dimmed or enlarged/],
      ["enlarged-symbol", "table", /dimmed or enlarged/],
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
          root: { scene: "pocket-table", element: "reel-cells" },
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
            root: { scene: "pocket-table", element: "reel-cells" },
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
  });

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
  });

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
          quiet: "box",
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

  it("catches a special sound only for low-1 on caret of Sample Six (fixQ3 #1)", async () => {
    const sample = await readGameFolder(join(gamesRoot, "sample-six"));
    const problems = await checkCelebration(
      withGame(sample, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        orchs["low1OnCaretSound"] = {
          title: "Sound only for low-1 on caret",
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

  it("catches a clip started with different strength or blend in quiet vs loss (fixQ3 #2)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const problems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        orchs["differentStrengthClip"] = {
          title: "Same clip with different strength/blend in quiet vs loss",
          on: { round: "win-rules-evaluated" },
          phase: "before",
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
                  target: "stage",
                  trigger: "playSceneClip",
                  wait: false,
                  with: {
                    scene: { value: "pocket-table" },
                    clip: { value: "win-sparkle" },
                    position: { value: [0, 0] },
                    strength: { value: 1 },
                    blend: { value: 0 },
                  },
                },
              ],
              else: [
                {
                  block: "call",
                  target: "stage",
                  trigger: "playSceneClip",
                  wait: false,
                  with: {
                    scene: { value: "pocket-table" },
                    clip: { value: "win-sparkle" },
                    position: { value: [0, 0] },
                    strength: { value: 0.5 },
                    blend: { value: 80 },
                  },
                },
              ],
            },
          ],
        };
      }),
    );
    expect(
      problems.some(
        (p) =>
          p.includes("exact-bet") &&
          p.includes("win-sparkle") &&
          (p.includes("strength") || p.includes("blend")),
      ),
      problems.join("\n"),
    ).toBe(true);
  });

  it("catches BONUS shown only in the losing round beside balance or win readout for 192 ms (fixQ3 #3)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const lossOnlyMod = defineModule(
      {
        name: "mechanaria-loss-only-bonus-frontend",
        version: "0.1.0",
        title: "Loss-only BONUS",
        about:
          "Shows BONUS beside balance or win only in a losing round for 192 ms.",
        settings: {},
        triggers: { showBonus: { finishes: "done" } },
        events: { done: {} },
        reads: {},
        references: { root: { kind: "element", title: "Target" } },
        fields: {},
        orchestrations: {},
      },
      (ctx, desc) => {
        const st = ctx.system(stage);
        const clk = ctx.system(clock);
        const el = st.element(ctx.references["root"]);
        return createRunning(desc, () => ({
          triggers: {
            showBonus() {
              if (!el) return;
              const node = el.attachText({ size: 18, color: "#ffd34d" });
              node.write("BONUS");
              clk.after(192, () => node.remove());
            },
          },
        }));
      },
    );

    for (const targetEl of ["balance-value", "win-value"] as const) {
      const input = withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        fe.children["lossBonus"] = {
          library: "mechanaria-loss-only-bonus-frontend",
          version: "0.1.0",
          references: { root: { scene: "pocket-table", element: targetEl } },
        };
        fe.orchestrations["runLossBonus"] = {
          title: "Show BONUS only on loss",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "equal",
                right: { value: "0" },
              },
              then: [
                { block: "call", target: "lossBonus", trigger: "showBonus" },
              ],
            },
          ],
        };
      });
      const problems = await checkCelebration({
        ...input,
        extraLibraries: [lossOnlyMod],
      });
      expect(
        problems.some((p) => p.includes("exact-bet") && p.includes(targetEl)),
        `${targetEl}: ${problems.join("\n")}`,
      ).toBe(true);
    }
  });

  it("catches reordered or duplicated non-box drawings on the highlight element (fixQ3 #4)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const makeDrawingDiffMod = (mode: "reordered" | "duplicate-count") =>
      defineModule(
        {
          name: "mechanaria-highlight-list-fault-frontend",
          version: "0.1.0",
          title: "Highlight drawing list fault",
          about:
            "Draws reordered or duplicated non-box shapes on win-outlines.",
          settings: {},
          triggers: {
            clear: { finishes: "done" },
            onLoss: { finishes: "done" },
            onQuiet: { finishes: "done" },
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
          const rectA = {
            shape: "rectangle" as const,
            x: 10,
            y: 10,
            width: 8,
            height: 8,
            fill: "#112233",
          };
          const rectB = {
            shape: "rectangle" as const,
            x: 24,
            y: 10,
            width: 8,
            height: 8,
            fill: "#445566",
          };
          let cancel: (() => void) | undefined;
          const showBriefly = (shapes: (typeof rectA)[]) => {
            cancel?.();
            drawing?.draw(shapes);
            cancel = clk.after(400, () => {
              cancel = undefined;
              drawing?.draw([]);
            });
          };
          return createRunning(desc, () => ({
            triggers: {
              clear() {
                cancel?.();
                cancel = undefined;
                drawing?.draw([]);
              },
              onLoss() {
                showBriefly(
                  mode === "reordered" ? [rectA, rectB] : [rectA, rectA],
                );
              },
              onQuiet() {
                showBriefly(mode === "reordered" ? [rectB, rectA] : [rectA]);
              },
            },
          }));
        },
      );

    for (const mode of ["reordered", "duplicate-count"] as const) {
      const mod = makeDrawingDiffMod(mode);
      const input = withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        fe.children["hlListFault"] = {
          library: "mechanaria-highlight-list-fault-frontend",
          version: "0.1.0",
          references: {
            root: { scene: "pocket-table", element: "win-outlines" },
          },
        };
        fe.orchestrations["clearHlListFault"] = {
          title: "Clear highlight drawing list fault on spin",
          on: { round: "round-started" },
          phase: "before",
          do: [{ block: "call", target: "hlListFault", trigger: "clear" }],
        };
        fe.orchestrations["runHlListFault"] = {
          title: "Run highlight drawing list fault",
          on: { round: "win-rules-evaluated" },
          phase: "before",
          do: [
            {
              block: "if",
              condition: {
                left: { from: "settled.win" },
                is: "equal",
                right: { value: "0" },
              },
              then: [
                { block: "call", target: "hlListFault", trigger: "onLoss" },
              ],
              else: [
                { block: "call", target: "hlListFault", trigger: "onQuiet" },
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
        problems.some(
          (p) =>
            p.includes("exact-bet") &&
            p.includes("win-outlines") &&
            /drawing|order|list/i.test(p),
        ),
        `${mode}: ${problems.join("\n")}`,
      ).toBe(true);
    }
  });

  it("catches a box absent for 155 ms, never visible (opacity 0), or half visible all the time (fixQ3 #5)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const makeBoxFaultMod = (
      mode: "gap-155ms" | "never-visible" | "half-visible",
    ) =>
      defineModule(
        {
          name: "mechanaria-box-presence-fault-frontend",
          version: "0.1.0",
          title: "Box presence fault",
          about: "Injects gap, invisible, or half-opacity plain box faults.",
          settings: {},
          triggers: {
            showFault: {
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
              showFault(data) {
                stopFrames?.();
                const raw =
                  (data["positions"] as [number, number][] | undefined) ?? [];
                const start = clk.now();
                const drawAt = (opacity: number | undefined) => {
                  if (!el || !drawing) return;
                  if (opacity === undefined) {
                    drawing.draw([]);
                    return;
                  }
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
                drawAt(
                  mode === "never-visible"
                    ? 0
                    : mode === "half-visible"
                      ? 0.5
                      : 1,
                );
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
                    if (mode === "gap-155ms") {
                      drawAt(elapsed >= 200 && elapsed < 355 ? undefined : 1);
                    } else if (mode === "never-visible") {
                      drawAt(0);
                    } else {
                      drawAt(0.5);
                    }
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

    for (const [mode, pattern] of [
      ["gap-155ms", /disappear|missing|absent|present/i],
      ["never-visible", /visible|opacity|0/i],
      ["half-visible", /full opacity|160|0\.5/i],
    ] as const) {
      const mod = makeBoxFaultMod(mode);
      const input = withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        delete fe.children["winPresentation"];
        fe.children["idleHighlight"] = {
          library: "mechanaria-win-highlight-frontend",
          version: "0.1.0",
          settings: {
            time: 600,
            maxTime: 1200,
            quiet: "box",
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
          settings: { mediumLimit: 3, bigLimit: 5 },
          references: {
            root: { scene: "pocket-table", element: "win-readout" },
            tick: { sound: "count-up-tick" },
          },
        };
        fe.children["faultBox"] = {
          library: "mechanaria-box-presence-fault-frontend",
          version: "0.1.0",
          references: {
            root: { scene: "pocket-table", element: "win-outlines" },
          },
        };
        delete fe.orchestrations["winSparkle"];
        delete fe.orchestrations["winFlourish"];
        delete fe.orchestrations["chimeOnFlourish"];
        fe.orchestrations["resetWinCounter"] = {
          title: "Reset counter on round start",
          on: { round: "round-started" },
          phase: "before",
          do: [
            { block: "call", target: "faultBox", trigger: "clear" },
            { block: "call", target: "winCounter", trigger: "reset" },
          ],
        };
        fe.orchestrations["presentFaultQuiet"] = {
          title: "Present faulty plain box then show amount",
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
                      target: "faultBox",
                      trigger: "showFault",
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
        extraLibraries: [mod],
      });
      expect(
        problems.some((p) => pattern.test(p)),
        `${mode}: ${problems.join("\n")}`,
      ).toBe(true);
    }
  });

  it("catches two-line quiet amount shown at 736 ms and single-line ending at 624 ms (fixQ3 #6)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));

    // 1. Two-line quiet round (1,200 ms): amount appears at 736 ms while line 2 boxes still run
    const earlyAt736Mod = defineModule(
      {
        name: "mechanaria-early-736-frontend",
        version: "0.1.0",
        title: "Early 736 ms trigger",
        about: "Emits ready 736 ms after win-rules-evaluated without blocking.",
        settings: {},
        triggers: {
          schedule: { finishes: "done" },
          cancel: { finishes: "done" },
        },
        events: { done: {}, fire: {} },
        reads: {},
        references: { root: { kind: "element", title: "Root" } },
        fields: {},
        orchestrations: {},
      },
      (ctx, desc) => {
        const clk = ctx.system(clock);
        let cancelTimer: (() => void) | undefined;
        return createRunning(desc, (announce) => ({
          triggers: {
            schedule() {
              cancelTimer?.();
              cancelTimer = clk.after(736, () => {
                cancelTimer = undefined;
                announce("fire", {});
              });
            },
            cancel() {
              cancelTimer?.();
              cancelTimer = undefined;
            },
          },
          snap() {
            cancelTimer?.();
            cancelTimer = undefined;
          },
        }));
      },
    );
    const twoLineEarly = await checkCelebration({
      ...withGame(pocket, (g) => {
        const fe = g["frontend"] as {
          children: Record<string, unknown>;
          orchestrations: Record<string, unknown>;
        };
        fe.children["early736"] = {
          library: "mechanaria-early-736-frontend",
          version: "0.1.0",
          references: { root: { scene: "pocket-table", element: "table" } },
        };
        fe.orchestrations["cancelEarly736"] = {
          title: "Cancel timer on round start",
          on: { round: "round-started" },
          phase: "before",
          do: [{ block: "call", target: "early736", trigger: "cancel" }],
        };
        fe.orchestrations["scheduleEarly736"] = {
          title: "Schedule amount at 736 ms on quiet win",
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
                { block: "call", target: "early736", trigger: "schedule" },
              ],
            },
          ],
        };
        fe.orchestrations["showEarly736"] = {
          title: "Show win amount at 736 ms",
          on: { target: "early736", event: "fire" },
          do: [
            {
              block: "if",
              condition: {
                left: { from: "lifecycle" },
                is: "equal",
                right: { value: "presenting" },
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
      extraLibraries: [earlyAt736Mod],
    });
    expect(
      twoLineEarly.some(
        (p) => p.includes("line+line") && /before boxes finished/i.test(p),
      ),
      twoLineEarly.join("\n"),
    ).toBe(true);

    // 2. Single-line quiet round ending at 624 ms (> 600 ms + 1 frame)
    const lateSingle = await checkCelebration(
      withGame(pocket, (g) => {
        const children = (
          g["frontend"] as {
            children: Record<string, { settings?: Record<string, unknown> }>;
          }
        ).children;
        const wp = children["winPresentation"]!;
        wp.settings = { ...wp.settings, "highlight.time": 616 };
      }),
    );
    expect(
      lateSingle.some((p) => /624 ms.*outside/i.test(p)),
      lateSingle.join("\n"),
    ).toBe(true);
  });

  it("passes a proper game that plays win-sparkle stars without moving symbols even though win clip exists (fixQ3 #7)", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const starsOnlyProblems = await checkCelebration(
      withGame(pocket, (g) => {
        const orchs = (
          g["frontend"] as { orchestrations: Record<string, unknown> }
        ).orchestrations;
        // Replace winSparkle so it plays only win-sparkle stars (never reelSet.playClip "win"),
        // while the "win" symbol clip still exists in pocket-table's motion file.
        orchs["winSparkle"] = {
          title: "Play win-sparkle stars only on celebrated wins",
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
              then: [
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
                          block: "for-each",
                          item: "cell",
                          in: { from: "win.positions" },
                          do: [
                            {
                              block: "call",
                              target: "stage",
                              trigger: "playSceneClip",
                              wait: false,
                              with: {
                                scene: { value: "pocket-table" },
                                clip: { value: "win-sparkle" },
                                position: { from: "cell" },
                              },
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        };
      }),
    );
    expect(starsOnlyProblems).toEqual([]);
  });

  it("reports a box that is dimmed and lit again in a two-line round at exactly the bet", async () => {
    const pocket = await readGameFolder(join(gamesRoot, "pocket-lines"));
    const win = pocket.rounds.get("win")!;
    /** The winning round, with each of its two lines paying half the bet. */
    const half = String(BigInt(win.wager) / 2n);
    let total = 0n;
    const events = win.events.map((event) => {
      const { payload } = event;
      if (payload.kind === "award-applied") {
        total += BigInt(half);
        return {
          ...event,
          delta: half,
          runningTotal: String(total),
          payload: { ...payload, requested: half },
        };
      }
      return {
        ...event,
        runningTotal: String(total),
        payload:
          payload.kind === "win-rules-evaluated"
            ? {
                ...payload,
                candidates: payload.candidates.map((line) => {
                  const amount =
                    line.disposition === "accepted"
                      ? half
                      : String(BigInt(half) / 2n);
                  return { ...line, amount, base: amount };
                }),
              }
            : payload,
      };
    });
    const atBet = mustPass(
      "The round at the bet",
      checkRecordedRound({ ...win, events, total: String(total) }),
    );
    const input = {
      game: pocket.game,
      scene: pocket.scene,
      manifest: pocket.manifest,
      rounds: new Map([["win", atBet]]),
    };
    expect(await checkCelebration(input)).toEqual([]);

    // The win boxes as they were: told that the round is above its bet, they dim.
    const create = winHighlight.create.bind(winHighlight);
    const spy = vi.spyOn(winHighlight, "create").mockImplementation((context) =>
      create({
        ...context,
        model: {
          ...context.model,
          read: (field) =>
            field === "settled.aboveBet" || context.model.read(field),
        },
      }),
    );
    try {
      const problems = await checkCelebration(input);
      expect(
        problems.some((problem) => /box pulsed/.test(problem)),
        problems.join("\n"),
      ).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("opening-six celebrates nothing it has not won, also in a loss with an opening", async () => {
    const folder = await readGameFolder(join(gamesRoot, "opening-six"));
    expect([...folder.rounds.keys()]).toContain("loss-open");
    // With a warning, the scene would be drawn without its movements.
    expect(folder.warnings).toEqual([]);
    expect(await checkCelebration(folder)).toEqual([]);
  });

  /**
   * The check of `folder`, in which `paying` says where the made movement of a round
   * that pays is, from the time of the losing round and whether the reel still opens.
   */
  const withPayingTime = async (
    folder: Awaited<ReturnType<typeof readGameFolder>>,
    paying: (time: number, opens: boolean) => number,
  ) => {
    const create = symbols.create.bind(symbols);
    let changed = 0;
    const spy = vi.spyOn(symbols, "create").mockImplementation((context) => {
      const cells = context.system(stage).element(context.references["cells"]);
      for (let column = 0; column < (cells?.grid.columns ?? 0); column += 1) {
        const reel = cells!.reel(column);
        const attach = reel.attachTall.bind(reel);
        reel.attachTall = (picture, beneath) => {
          const node = attach(picture, beneath);
          return {
            ...node,
            show: (state) => {
              const time = state?.clip?.time;
              if (
                time === undefined ||
                context.model.read("settled.win") === "0"
              ) {
                node.show(state);
                return;
              }
              // The clip of the game goes round from 1,000 ms on.
              const shown = paying(time, state!.rise < 1 || time < 1000);
              if (shown !== time) changed += 1;
              node.show({
                ...state!,
                clip: { ...state!.clip!, time: shown },
              });
            },
          };
        };
      }
      return create(context);
    });
    try {
      const problems = await checkCelebration(folder);
      expect(changed).toBeGreaterThan(0);
      return problems;
    } finally {
      spy.mockRestore();
    }
  };

  /** The check of Opening Six, which must report the reels of `paying`. */
  const reportsPayingTime = async (
    paying: (time: number, opens: boolean) => number,
  ) => {
    const folder = await readGameFolder(join(gamesRoot, "opening-six"));
    const problems = await withPayingTime(folder, paying);
    expect(
      // A round that nothing skips, where both runs are at the same moment.
      problems.some((problem) =>
        /exact-bet\] .*reel state changed/.test(problem),
      ),
      problems.join("\n"),
    ).toBe(true);
  };

  it("reports an opening that runs differently in a paying round, though only by its time", async () => {
    await reportsPayingTime((time, opens) => (opens ? time + 7 : time));
  });

  it("reports a loop that stops in a paying round", async () => {
    await reportsPayingTime((time, opens) => (opens ? time : 1000));
  });

  it("reports a loop that jumps in a paying round", async () => {
    await reportsPayingTime((time, opens) => (opens ? time : time + 400));
  });

  it("raises no alarm for a difference that only rounding numbers makes", async () => {
    // A wave starts reels at times that are no whole numbers.
    const folder = await readGameFolder(join(gamesRoot, "opening-six"));
    expect(await withPayingTime(folder, (time) => time + 1e-10)).toEqual([]);
  });

  it("falling-six big-win celebrates once at the end after quiet steps, and a round ending on a win at cap does the same", async () => {
    const folder = await readGameFolder(join(gamesRoot, "falling-six"));
    const bigWin = folder.rounds.get("big-win")!;
    expect(bigWin).toBeDefined();

    const playCascade = async (round: typeof bigWin) => {
      const scenes = scenesOf({ scene: folder.scene });
      const { network, engine, input, audio, stage, clock, failures, read } =
        openHeadlessGame({
          game: folder.game,
          scenes,
          libraries: registry,
          reelsCellsByScene: new Map([["pocket-table", "reel-cells"]]),
          post: (path, msg) => {
            if (path === "/api/session") {
              return Promise.resolve({
                sessionId: "a".repeat(32),
                balance: "100000",
                currency: "EUR",
                language: "en",
                rules: {
                  betLevels: ["100", "200", "500", "1000"],
                  minimumSpinMs: 0,
                  autoplay: false,
                  quickStop: false,
                  turbo: false,
                },
              });
            }
            const req = msg as Readonly<Record<string, unknown>>;
            const win = (BigInt(round.total) * 100n) / BigInt(round.wager);
            return Promise.resolve({
              outcome: "settled",
              requestId:
                typeof req["requestId"] === "string" ? req["requestId"] : "",
              bet: "100",
              balance: String(100_000n - 100n + win),
              round,
            });
          },
        });
      const stepUntil = async (max: number, stop: () => boolean) => {
        for (let i = 0; i < max; i++) {
          await settleMicrotasks(24);
          if (stop()) return;
          clock.advance(16);
        }
      };
      network.start(engine);
      await stepUntil(100, () => read("lifecycle") === "idle");

      const firstEvalIdx = round.events.findIndex(
        (e) => e.payload.kind === "win-rules-evaluated",
      );
      const roundCompletedIdx = round.events.length - 1;
      input.press({ scene: "pocket-table", element: "spin-button" });
      await stepUntil(200, () => read("lifecycle") === "presenting");
      await stepUntil(
        500,
        () => (read("round.cursor") as number) >= firstEvalIdx,
      );

      const startMs = clock.system.now();
      const soundsBeforeEnd: string[] = [];
      const soundsAtEnd: string[] = [];
      const clipsBeforeEnd: string[] = [];
      const clipsAtEnd: string[] = [];
      let boxesDuringEndCelebration = false;
      let lastSound = audio.started().length;
      let lastClip = stage.playedClips.length;

      for (let i = 0; i < 1500; i++) {
        await settleMicrotasks(24);
        const cur = read("round.cursor") as number;
        const fresh = audio.started().slice(lastSound);
        lastSound = audio.started().length;
        const freshClips = stage.playedClips.slice(lastClip).map((c) => c.clip);
        lastClip = stage.playedClips.length;
        if (cur < roundCompletedIdx) {
          // Symbols that fall stop as reels do, and that is all that is heard.
          soundsBeforeEnd.push(...fresh.filter((s) => s !== "reel-stop"));
          clipsBeforeEnd.push(...freshClips);
        } else {
          soundsAtEnd.push(...fresh);
          clipsAtEnd.push(...freshClips);
          if (read("lifecycle") === "presenting") {
            const outlines =
              stage.snapshot().scenes["pocket-table"]?.elements["win-outlines"];
            const shapes =
              outlines?.attached.flatMap((a) =>
                "shapes" in a ? a.shapes : [],
              ) ?? [];
            if (shapes.length > 0) boxesDuringEndCelebration = true;
          }
        }
        if (read("lifecycle") === "idle") break;
        clock.advance(16);
      }

      const durationMs = clock.system.now() - startMs;
      const result = {
        failures,
        lifecycle: read("lifecycle"),
        settledWin: read("settled.win"),
        shownWin: read("shown.win"),
        durationMs,
        soundsBeforeEnd,
        soundsAtEnd,
        clipsBeforeEnd,
        clipsAtEnd,
        boxesDuringEndCelebration,
      };
      engine.stop();
      network.stop();
      return result;
    };

    const bigRes = await playCascade(bigWin);
    expect(bigRes.failures).toEqual([]);
    expect(bigRes.lifecycle).toBe("idle");
    expect(bigRes.shownWin).toBe("800");
    expect(bigRes.soundsBeforeEnd).toEqual([]);
    expect(bigRes.clipsBeforeEnd).toEqual([]);
    expect(bigRes.soundsAtEnd.filter((s) => s === "line-win")).toHaveLength(1);
    expect(
      bigRes.soundsAtEnd.filter((s) => s === "count-up-tick"),
    ).toHaveLength(1);
    expect(bigRes.soundsAtEnd.filter((s) => s === "special-win")).toHaveLength(
      1,
    );
    expect(bigRes.clipsAtEnd.filter((c) => c === "win-big")).toHaveLength(1);
    expect(bigRes.clipsAtEnd.filter((c) => c === "logo-win")).toHaveLength(1);
    expect(bigRes.clipsAtEnd.filter((c) => c === "particles-big")).toHaveLength(
      1,
    );
    expect(bigRes.clipsAtEnd.filter((c) => c === "way-back")).toHaveLength(1);
    expect(bigRes.boxesDuringEndCelebration).toBe(false);
    expect(bigRes.durationMs).toBeLessThan(13_000);

    // A cascade round that reaches its cap right after a win (no trailing fall or empty eval)
    // still plays its single celebration at the end.
    const secondAwardIdx = bigWin.events.findIndex(
      (e, i) => i > 10 && e.payload.kind === "award-applied",
    );
    const cappedEvents = bigWin.events.slice(0, secondAwardIdx + 1).concat({
      ...bigWin.events.at(-1)!,
      sequence: secondAwardIdx + 1,
      runningTotal: bigWin.events[secondAwardIdx]!.runningTotal,
    });
    const cappedRound = mustPass(
      "Capped cascade round",
      checkRecordedRound({
        ...bigWin,
        total: bigWin.events[secondAwardIdx]!.runningTotal,
        rules: {
          ...bigWin.rules,
          cap: bigWin.events[secondAwardIdx]!.runningTotal,
        },
        events: cappedEvents,
      }),
    );
    const capRes = await playCascade(cappedRound);
    expect(capRes.failures).toEqual([]);
    expect(capRes.lifecycle).toBe("idle");
    expect(capRes.shownWin).toBe("250");
    expect(capRes.soundsBeforeEnd).toEqual([]);
    expect(capRes.clipsBeforeEnd).toEqual([]);
    expect(capRes.soundsAtEnd.filter((s) => s === "line-win")).toHaveLength(1);
    expect(
      capRes.soundsAtEnd.filter((s) => s === "count-up-tick"),
    ).toHaveLength(1);
    expect(capRes.clipsAtEnd.filter((c) => c === "win-small")).toHaveLength(1);
    expect(capRes.clipsAtEnd.filter((c) => c === "logo-win")).toHaveLength(1);
    expect(
      capRes.clipsAtEnd.filter((c) => c === "particles-small"),
    ).toHaveLength(1);
    expect(capRes.clipsAtEnd.filter((c) => c === "way-back")).toHaveLength(1);

    // Tension, pull back, blur, and spring belong only to the first grid; tension darkening never runs into a fall.
    const featureRound = folder.rounds.get("feature")!;
    expect(featureRound).toBeDefined();
    {
      const scenes = scenesOf({ scene: folder.scene });
      const { network, engine, input, audio, stage, clock, failures, read } =
        openHeadlessGame({
          game: folder.game,
          scenes,
          libraries: registry,
          reelsCellsByScene: new Map([["pocket-table", "reel-cells"]]),
          post: (path, msg) => {
            if (path === "/api/session") {
              return Promise.resolve({
                sessionId: "b".repeat(32),
                balance: "100000",
                currency: "EUR",
                language: "en",
                rules: {
                  betLevels: ["100", "200", "500", "1000"],
                  minimumSpinMs: 0,
                  autoplay: false,
                  quickStop: false,
                  turbo: false,
                },
              });
            }
            if (path === "/api/spin") {
              const req = msg as { requestId: string; bet: string };
              return Promise.resolve({
                outcome: "settled",
                requestId: req.requestId,
                bet: req.bet,
                balance: String(
                  100_000n -
                    BigInt(req.bet) +
                    (BigInt(featureRound.total) * BigInt(req.bet)) /
                      BigInt(featureRound.wager),
                ),
                round: featureRound,
              });
            }
            return Promise.reject(new Error(`Unexpected ${path}`));
          },
        });
      const stepUntil = async (max: number, stop: () => boolean) => {
        for (let i = 0; i < max; i++) {
          await settleMicrotasks(24);
          if (stop()) return;
          clock.advance(16);
        }
      };
      network.start(engine);
      await stepUntil(100, () => read("lifecycle") === "idle");

      const firstEvalIdx = featureRound.events.findIndex(
        (e) => e.payload.kind === "win-rules-evaluated",
      );
      const firstFallIdx = featureRound.events.findIndex(
        (e) => e.payload.kind === "grid-transformed",
      );
      expect(firstFallIdx).toBeGreaterThan(firstEvalIdx);

      input.press({ scene: "pocket-table", element: "spin-button" });
      await stepUntil(200, () => read("lifecycle") === "presenting");

      let minShadeBeforeEval = 1;
      let minShadeFromFalls = 1;
      let maxBlurFromFalls = 0;
      let maxOffsetFromFalls = 0;
      const reelSoundsFromFalls: string[] = [];
      let lastSound = audio.started().length;

      for (let i = 0; i < 1500; i++) {
        await settleMicrotasks(24);
        const cur = read("round.cursor") as number;
        const snap = stage.snapshot().scenes["pocket-table"];
        const bgShade = snap?.elements["game-background"]?.shade ?? 1;
        const fresh = audio.started().slice(lastSound);
        lastSound = audio.started().length;
        if (cur < firstEvalIdx) {
          if (bgShade < minShadeBeforeEval) minShadeBeforeEval = bgShade;
        }
        if (cur >= firstFallIdx) {
          if (bgShade < minShadeFromFalls) minShadeFromFalls = bgShade;
          for (const reel of snap?.elements["reel-cells"]?.reels ?? []) {
            if ((reel.blur ?? 0) > maxBlurFromFalls) {
              maxBlurFromFalls = reel.blur ?? 0;
            }
            if (Math.abs(reel.pose.y) > maxOffsetFromFalls) {
              maxOffsetFromFalls = Math.abs(reel.pose.y);
            }
          }
          for (const s of fresh) {
            // Symbols that land sound as a stopping reel does, and no reel spins.
            if (s === "reel-spin") {
              reelSoundsFromFalls.push(s);
            }
          }
        }
        if (read("lifecycle") === "idle") break;
        clock.advance(16);
      }

      expect(failures).toEqual([]);
      expect(read("lifecycle")).toBe("idle");
      expect(minShadeBeforeEval).toBeLessThan(0.7);
      expect(minShadeFromFalls).toBe(1);
      expect(maxBlurFromFalls).toBe(0);
      expect(maxOffsetFromFalls).toBe(0);
      expect(reelSoundsFromFalls).toEqual([]);
      engine.stop();
      network.stop();
    }

    // Verify skip, jump, reload, and mid-count rotation on two-wins (0.50 -> 5.50) keep monotonic amounts and exact totals.
    const twoWinsRound = folder.rounds.get("two-wins")!;
    {
      const scenes = scenesOf({ scene: folder.scene });
      const openTwoWins = () => {
        const ctx = openHeadlessGame({
          game: folder.game,
          scenes,
          libraries: registry,
          reelsCellsByScene: new Map([["pocket-table", "reel-cells"]]),
          post: (path, msg) => {
            if (path === "/api/session") {
              return Promise.resolve({
                sessionId: "c".repeat(32),
                balance: "100000",
                currency: "EUR",
                language: "en",
                rules: {
                  betLevels: ["100", "200", "500", "1000"],
                  minimumSpinMs: 0,
                  autoplay: false,
                  quickStop: false,
                  turbo: false,
                },
              });
            }
            if (path === "/api/spin") {
              const req = msg as { requestId: string; bet: string };
              return Promise.resolve({
                outcome: "settled",
                requestId: req.requestId,
                bet: req.bet,
                balance: "100450",
                round: twoWinsRound,
              });
            }
            return Promise.reject(new Error(`Unexpected ${path}`));
          },
        });
        const winText = () => {
          const att =
            ctx.stage.snapshot().scenes["pocket-table"]?.elements["win-value"]
              ?.attached ?? [];
          const found = att.find((a) => "text" in a);
          return found && "text" in found ? found.text : "";
        };
        return { ...ctx, winText };
      };

      // 1. Live play with mid-celebration rotation: never drops, rises smoothly from €0.50 to €5.50.
      const live = openTwoWins();
      live.network.start(live.engine);
      await live.until(() => live.read("lifecycle") === "idle");
      live.input.press({ scene: "pocket-table", element: "spin-button" });
      await live.until(() => live.read("lifecycle") === "presenting");
      let maxSeen = 0n;
      let rotated = false;
      const roundCompletedIdx = twoWinsRound.events.length - 1;
      for (let i = 0; i < 1500; i += 1) {
        await settleMicrotasks(12);
        const cur = Number(live.read("round.cursor"));
        if (!rotated && cur >= roundCompletedIdx) {
          live.stage.turn(true);
          rotated = true;
        }
        const t = live.winText();
        const digits = t.replace(/[^0-9]/g, "");
        const val = digits ? BigInt(digits) : 0n;
        expect(val).toBeGreaterThanOrEqual(maxSeen);
        if (val > maxSeen) maxSeen = val;
        if (live.read("lifecycle") === "idle") break;
        live.clock.advance(16);
      }
      expect(rotated).toBe(true);
      expect(live.winText()).toBe("€5.50");
      expect(live.read("shown.win")).toBe("550");

      // 2. Jump to right after the 2nd award (before round-completed): holds €0.50, then walkOn counts to €5.50 without dropping.
      const secondAwardIdx = twoWinsRound.events
        .map((e, idx) => (e.payload.kind === "award-applied" ? idx : -1))
        .filter((idx) => idx >= 0)
        .at(-1)!;
      live.engine.jumpTo(secondAwardIdx + 1);
      await settleMicrotasks(12);
      expect(live.winText()).toBe("€0.50");
      live.engine.walkOn();
      let jumpMax = 50n;
      for (let i = 0; i < 1000; i += 1) {
        await settleMicrotasks(12);
        const digits = live.winText().replace(/[^0-9]/g, "");
        const val = digits ? BigInt(digits) : 0n;
        expect(val).toBeGreaterThanOrEqual(jumpMax);
        if (val > jumpMax) jumpMax = val;
        if (live.read("lifecycle") === "idle") break;
        live.clock.advance(16);
      }
      expect(live.winText()).toBe("€5.50");

      // 3. Skip mid-cascade and reload (resumeAt) both settle at €5.50.
      live.engine.jumpTo(secondAwardIdx);
      live.engine.walkOn();
      await settleMicrotasks(12);
      live.engine.skip();
      await settleMicrotasks(12);
      expect(live.winText()).toBe("€5.50");
      expect(live.read("shown.win")).toBe("550");

      live.engine.resumeAt({
        outcome: "settled",
        requestId: "reload-two-wins",
        bet: "100",
        balance: "100450",
        round: twoWinsRound,
      });
      await settleMicrotasks(12);
      expect(live.winText()).toBe("€5.50");
      expect(live.read("shown.win")).toBe("550");
      expect(live.failures).toEqual([]);
      live.engine.stop();
      live.network.stop();
    }

    const twoWinsOnly = {
      ...folder,
      rounds: new Map([["two-wins", twoWinsRound]]),
      math: { rounds: [twoWinsRound] },
    };

    // checkCelebration refuses any game whose displayed win amount drops within a round.
    const droppingProblems = await checkCelebration(
      withGame(twoWinsOnly, (g) => {
        const fe = g["frontend"] as {
          orchestrations: Record<
            string,
            { do: { then?: { then?: unknown[] }[] }[] }
          >;
        };
        const celebrate = fe.orchestrations["celebrateCount"]!;
        const inner = celebrate.do[0]!.then![0]!.then!;
        inner.unshift({
          block: "call",
          target: "winPresentation.counter",
          trigger: "reset",
        });
      }),
    );
    expect(
      droppingProblems.some((p) => p.includes("shown win amount dropped")),
      `expected checkCelebration to flag dropping win amount, got: ${droppingProblems.join("; ")}`,
    ).toBe(true);

    // checkCelebration catches figure jump, logo, or particles firing before the total exceeds the bet.
    for (const [orchName, expectedClip] of [
      ["figureOnWin", "win-medium"],
      ["logoOnWin", "logo-win"],
      ["particlesOnWin", "particles-medium"],
    ] as const) {
      const brokenProblems = await checkCelebration(
        withGame(twoWinsOnly, (g) => {
          const fe = g["frontend"] as {
            orchestrations: Record<string, { do: { then?: unknown[] }[] }>;
          };
          const orch = fe.orchestrations[orchName]!;
          orch.do = (orch.do[0]?.then ?? []) as { then?: unknown[] }[];
        }),
      );
      expect(
        brokenProblems.some((p) => p.includes(expectedClip)),
        `expected checkCelebration to flag ${expectedClip} when ${orchName} is ungated`,
      ).toBe(true);
    }
  });

  describe("with taller portrait rows, whose strips keep how far they went", () => {
    const tallRows = async () => {
      const copy = await mkdtemp(join(tmpdir(), "tall-rows-"));
      try {
        await cp(join(gamesRoot, "pocket-lines"), copy, {
          recursive: true,
          filter: (source) => !source.includes("node_modules"),
        });
        const file = join(copy, "scene", "scene.json");
        const document = JSON.parse(await readFile(file, "utf8")) as {
          layouts: { portrait: { rowScale?: number } };
        };
        document.layouts.portrait.rowScale = 1.25;
        await writeFile(file, JSON.stringify(document));
        const folder = await readGameFolder(copy);
        expect(folder.warnings).toEqual([]);
        expect(folder.scene.motion).toBeDefined();
        return folder;
      } finally {
        await rm(copy, { recursive: true });
      }
    };

    it("compares a round after a skipped big win with one after a loss", async () => {
      expect(await checkCelebration(await tallRows())).toEqual([]);
    });

    /**
     * The problems of a game in which `fault` happens to a symbol of the strip, `row`
     * rows below the top row, only in a loss that follows a win.
     */
    const withStripFault = async (
      row: number,
      fault: (at: {
        readonly cells: StageElement;
        readonly reel: ReelPart;
        readonly picture: SymbolNode;
        readonly symbol: string;
      }) => void,
    ) => {
      const create = symbols.create.bind(symbols);
      let faults = 0;
      const spy = vi.spyOn(symbols, "create").mockImplementation((context) => {
        const cells = context
          .system(stage)
          .element(context.references["cells"])!;
        let won = false;
        for (let column = 0; column < cells.grid.columns; column += 1) {
          const reel = cells.reel(column);
          const attach = reel.attachSymbol.bind(reel);
          reel.attachSymbol = (center, at) => {
            const picture = attach(center, at);
            if (at !== row) return picture;
            return {
              ...picture,
              show: (symbol) => {
                picture.show(symbol);
                const win = context.model.read("settled.win");
                if (win !== "0") won = true;
                else if (won && symbol !== undefined) {
                  faults += 1;
                  fault({ cells, reel, picture, symbol });
                }
              },
            };
          };
        }
        return create(context);
      });
      try {
        const problems = await checkCelebration(await tallRows());
        expect(faults).toBeGreaterThan(0);
        return problems.filter((problem) =>
          problem.includes("skipped-big-win"),
        );
      } finally {
        spy.mockRestore();
      }
    };

    it("reports a passing symbol that is dimmed in a loss", async () => {
      const problems = await withStripFault(-1, ({ reel }) => {
        reel.shade!(0.5);
      });
      expect(problems.join("\n")).toMatch(/state changed/);
    });

    it("reports a passing symbol that is enlarged in a loss", async () => {
      const problems = await withStripFault(-1, ({ cells }) => {
        cells.setSymbolWin!({
          sheetOpacity: 0,
          nonWinnerScale: 1.2,
          winners: [],
        });
      });
      expect(problems.join("\n")).toMatch(/state changed/);
    });

    // Only the pictures of the three rows can play a clip, also on a passing symbol.
    it("reports a passing symbol that plays a clip in a loss", async () => {
      const problems = await withStripFault(0, ({ picture }) => {
        void picture.playClip("win");
      });
      expect(problems.join("\n")).toMatch(/clip/i);
    });

    it("reports another symbol in the three rows of a loss", async () => {
      const problems = await withStripFault(0, ({ picture, symbol }) => {
        picture.show(symbol === "cherry" ? "lemon" : "cherry");
      });
      expect(problems.join("\n")).toMatch(/state changed/);
    });
  });
});
