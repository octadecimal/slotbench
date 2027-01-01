import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ONE_SHARE,
  USTAR_BLOCK_SIZE,
  computeCheckpointSha256,
  computeDistributionHash,
  computeMathHash,
  computePlanHash,
  computeRunHash,
  projectRoundTimeline,
  decodeUtf8Strict,
  encodeCanonicalJsonLine,
  encodeUtf8,
  makeShare,
  parseCanonicalJsonObject,
  parseCanonicalRunMath,
  sha256Hex,
  shareEquals,
  verifyArchive,
  type Checkpoint,
  type DiversityFamily,
  type DiversityFits,
  type FrozenAllocation,
  type GenerationSettings,
  type JsonArray,
  type JsonObject,
  type MaximumReturnPolicyKind,
  type PatternPins,
} from "./index.js";
import { verifySymbolConversionRound } from "./symbol-conversion.js";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const V1_FIXTURE = resolve(
  REPO_ROOT,
  "libs/emotiona/export/examples/fixtures/lines-v1.tar",
);
const RUN_FIXTURES_DIR = resolve(
  REPO_ROOT,
  "libs/emotiona/export/tests/fixtures",
);

function loadFixture(path: string): Uint8Array {
  return new Uint8Array(readFileSync(path));
}

function loadRunFixture(filename: string): Uint8Array {
  return loadFixture(resolve(RUN_FIXTURES_DIR, filename));
}

describe("reel shift packages", () => {
  it("replays the original and shifted wins for an exact mean of 16/3", () => {
    const verified = verifyArchive(loadRunFixture("run-v8-reel-shift.tar"));
    if (!verified.ok) throw new Error(verified.error.message);
    const { archive } = verified;
    if (archive.kind !== "run-package") throw new Error("expected run package");
    expect(archive.odds.rtp).toEqual(makeShare(16n, 3n));
    expect(archive.math.requiredEventCapabilities).toEqual([
      "grid-transformations",
      "reel-shift",
    ]);
    const round = archive.rounds.find((round) => round["total"] === "8000000")!;
    const frames = projectRoundTimeline(archive, round);
    const shift = frames.findIndex(({ kind }) => kind === "grid-transformed");
    expect(frames[shift]?.title).toBe("Shift reels 2 down");
    expect(frames[shift]?.transformation?.reelMoves).toEqual([[1, 1, 0]]);
    expect(frames[shift - 1]?.kind).toBe("award-applied");
    expect(frames[shift + 1]?.kind).toBe("win-rules-evaluated");
    expect(frames[shift + 2]?.kind).toBe("award-applied");
  });

  it("rejects mismatched final stops and a missing reel shift capability", () => {
    const bytes = loadRunFixture("run-v8-reel-shift.tar");
    const altered = repackWithRecomputedDigests(bytes, (_manifest, parts) => {
      const ledger = parts.find(({ path }) => path === "events.ndjson")!;
      const rounds = parseNdjson(ledger.body);
      const shifted = rounds.find(({ total }) => total === "8000000")!;
      const events = shifted["events"] as {
        payload: Record<string, unknown>;
      }[];
      const move = events.find(
        ({ payload }) => payload["operation"] === "reel-shift",
      )!;
      move.payload["reelMoves"] = [[1, 1, 2]];
      ledger.body = encodeNdjson(rounds);
    });
    const result = verifyArchive(altered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toMatch(/moves disagree/u);
    const noCapability = repackWithRecomputedDigests(bytes, (manifest) => {
      manifest["requiredEventCapabilities"] = ["grid-transformations"];
    });
    expect(verifyArchive(noCapability).ok).toBe(false);
  });
});

describe("symbol drop packages", () => {
  interface Evidence {
    payload: Record<string, unknown>;
    sequence: number;
  }

  const alter = (
    filename: string,
    change: (events: Evidence[]) => boolean,
  ): Uint8Array =>
    repackWithRecomputedDigests(
      loadRunFixture(filename),
      (_manifest, parts) => {
        const ledger = parts.find(({ path }) => path === "events.ndjson")!;
        const rounds = parseNdjson(ledger.body);
        let changed = false;
        for (const round of rounds) {
          changed = change(round["events"] as Evidence[]) || changed;
        }
        expect(changed).toBe(true);
        ledger.body = encodeNdjson(rounds);
      },
    );

  const first = (
    operation: string,
    change: (payload: Record<string, unknown>) => void,
  ) => {
    return (events: Evidence[]) => {
      const event = events.find(
        ({ payload }) => payload["operation"] === operation,
      );
      if (event) change(event.payload);
      return event !== undefined;
    };
  };

  it("replays three drops and highlights only lines that receive a credit", () => {
    const verified = verifyArchive(loadRunFixture("run-v8-symbol-drops.tar"));
    if (!verified.ok) throw new Error(verified.error.message);
    const { archive } = verified;
    if (archive.kind !== "run-package") throw new Error("expected run package");
    expect(archive.odds.rtp).toEqual(makeShare(9n, 1n));
    expect(archive.math.requiredEventCapabilities).toEqual([
      "grid-transformations",
      "symbol-drops",
    ]);
    const round = archive.rounds.find(
      (round) => round["total"] === "14000000",
    )!;
    const frames = projectRoundTimeline(archive, round);
    const changes = frames.filter(({ kind }) => kind === "grid-transformed");
    expect(changes.map(({ title }) => title)).toEqual([
      "Value symbols leave · ×1 collector",
      "Symbols fall",
      "Value symbols leave · ×2 collectors",
      "Symbols fall",
      "Value symbols leave · ×2 collectors",
      "Symbols fall",
    ]);
    expect(changes[1]?.transformation?.reelMoves).toEqual([
      [0, 3, 2],
      [1, 1, 0],
      [2, 1, 0],
    ]);
    const evaluations = frames.filter(
      ({ kind }) => kind === "win-rules-evaluated",
    );
    expect(
      evaluations.map(({ winningPositions }) => winningPositions.length),
    ).toEqual([3, 4, 0, 0]);
  });

  it("verifies the setting that removes symbols only once collected", () => {
    const verified = verifyArchive(
      loadRunFixture("run-v8-symbol-drops-collected.tar"),
    );
    if (!verified.ok) throw new Error(verified.error.message);
  });

  it.each([
    [
      "a top stop",
      first("symbol-fall", (payload) => {
        (payload["reelMoves"] as number[][])[0]![2] = 1;
      }),
    ],
    [
      "an entering symbol",
      first("symbol-fall", (payload) => {
        (payload["after"] as string[][])[0]![0] = "C";
      }),
    ],
    [
      "a collector count",
      first("symbol-leave", (payload) => {
        payload["markerCount"] = 2;
      }),
    ],
    [
      "a missing drop",
      (events: Evidence[]) => {
        const falls = events.flatMap(({ payload }, index) =>
          payload["operation"] === "symbol-fall" ? [index] : [],
        );
        const index = falls.at(-1) ?? -1;
        if (index < 0) return false;
        events.splice(index, 1);
        events.forEach((event, sequence) => (event.sequence = sequence));
        return true;
      },
    ],
  ])("rejects %s that the frozen strips disprove", (_name, change) => {
    expect(verifyArchive(alter("run-v8-symbol-drops.tar", change)).ok).toBe(
      false,
    );
  });

  it("rejects a removal without a collector when symbols leave once collected", () => {
    const altered = repackWithRecomputedDigests(
      loadRunFixture("run-v8-symbol-drops-collected.tar"),
      (_manifest, parts) => {
        const ledger = parts.find(({ path }) => path === "events.ndjson")!;
        const rounds = parseNdjson(ledger.body);
        const round = rounds.find(({ total }) => total === "2000000")!;
        const events = round["events"] as Evidence[];
        const reveal = events.find(
          ({ payload }) => payload["kind"] === "grid-revealed",
        )!;
        const grid = reveal.payload["columns"] as string[][];
        // Three P show on the bottom row, with no collector on the board.
        const positions = [
          [0, 2],
          [1, 2],
          [2, 2],
        ];
        expect([grid[0]![2], grid[1]![2], grid[2]![2]]).toEqual([
          "P",
          "P",
          "P",
        ]);
        const emptied: (string | null)[][] = grid.map((reel, index) =>
          reel.map((symbol, row) => (index < 3 && row === 2 ? null : symbol)),
        );
        expect(
          emptied.flat().filter((cell) => ["K", "P", "Q"].includes(cell ?? "")),
        ).toEqual([]);
        const end = events.length - 1;
        events.splice(end, 0, {
          ...events[end]!,
          payload: {
            kind: "grid-transformed",
            operation: "symbol-leave",
            action: "symbol-leave",
            before: grid,
            after: emptied,
            positions,
            held: [],
            drawSequences: [],
            collected: "0",
            subtotal: "3000000",
            markerCount: 0,
          },
        });
        events.forEach((event, sequence) => (event.sequence = sequence));
        ledger.body = encodeNdjson(rounds);
      },
    );
    const result = verifyArchive(altered);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe(
      "expected round-completed in symbol drop ledger",
    );
  });

  it("rejects a line credit that pays a trio again", () => {
    const micro = 1_000_000n;
    const plus = (amount: unknown, extra: bigint) =>
      (BigInt(String(amount)) + extra).toString();
    // Board two is due 3× on a trio that already got 2×. Crediting the full 5×
    // turns the 14× round into 16×, and every total moves with it.
    const bytes = loadRunFixture("run-v8-symbol-drops.tar");
    const original = verifyArchive(bytes);
    if (!original.ok) throw new Error(original.error.message);
    const { archive } = original;
    if (archive.kind !== "run-package") throw new Error("expected run package");
    const planHash = computePlanHash({
      ...archive.allocation,
      rtp: makeShare(10n, 1n),
      exacts: archive.allocation.exacts.map((exact) =>
        exact.payout === 14n * micro
          ? { ...exact, payout: 16n * micro }
          : exact,
      ),
    });
    const runHash = computeRunHash(planHash, archive.settings);
    const altered = repackWithRecomputedDigests(bytes, (manifest, parts) => {
      const part = (name: string) => parts.find(({ path }) => path === name)!;
      const rounds = parseNdjson(part("events.ndjson").body);
      const round = rounds.find(({ total }) => total === "14000000")!;
      const events = round["events"] as (Evidence & {
        delta: string;
        runningTotal: string;
      })[];
      const credit = events.findIndex(
        ({ payload }) =>
          payload["kind"] === "award-applied" &&
          !String(payload["id"]).endsWith(".collection") &&
          payload["requested"] === String(3n * micro),
      );
      expect(credit).toBeGreaterThan(-1);
      events[credit]!.payload["requested"] = String(5n * micro);
      events[credit]!.delta = String(5n * micro);
      for (const event of events.slice(credit)) {
        event.runningTotal = plus(event.runningTotal, 2n * micro);
      }
      round["total"] = String(16n * micro);
      part("events.ndjson").body = encodeNdjson(rounds);

      const pool = parseNdjson(part("pool.ndjson").body);
      pool.find(({ payout }) => payout === "14000000")!["payout"] = String(
        16n * micro,
      );
      part("pool.ndjson").body = encodeNdjson(pool);

      const targets = JSON.parse(
        new TextDecoder().decode(part("targets.json").body),
      ) as JsonObject & {
        checkpoint: { runHash: string };
        allocation: {
          exacts: { payout: string }[];
          rtp: { numerator: string };
        };
      };
      targets.allocation.exacts.find(
        ({ payout }) => payout === "14000000",
      )!.payout = String(16n * micro);
      targets.allocation.rtp.numerator = "10";
      targets.checkpoint.runHash = runHash;
      part("targets.json").body = encodeCanonicalJsonLine(targets);
      (manifest["odds"] as { rtp: { numerator: string } }).rtp.numerator = "10";
      manifest["planHash"] = planHash;
      manifest["runHash"] = runHash;
    });
    const result = verifyArchive(altered);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toBe(
      "symbol drop credit disagrees with the rebuilt board",
    );
  });

  it("rejects a package without the symbol drop capability", () => {
    const altered = repackWithRecomputedDigests(
      loadRunFixture("run-v8-symbol-drops.tar"),
      (manifest) => {
        manifest["requiredEventCapabilities"] = ["grid-transformations"];
      },
    );
    expect(verifyArchive(altered).ok).toBe(false);
  });
});

describe("symbol conversion packages", () => {
  interface Evidence {
    payload: Record<string, unknown>;
    sequence: number;
  }
  const fixture = () => loadRunFixture("run-v8-symbol-conversion.tar");

  // The manifest counts the events, so a removed one fails for what it removes.
  const alter = (change: (events: Evidence[]) => void): Uint8Array =>
    repackWithRecomputedDigests(fixture(), (manifest, parts) => {
      const ledger = parts.find(({ path }) => path === "events.ndjson")!;
      const rounds = parseNdjson(ledger.body);
      const events = rounds[0]!["events"] as Evidence[];
      change(events);
      (manifest["odds"] as { eventCount: number }).eventCount = events.length;
      ledger.body = encodeNdjson(rounds);
    });

  /** Repack under a changed definition, with every identity that names it. */
  const redefine = (from: string, to: string): Uint8Array =>
    repackWithRecomputedDigests(fixture(), (manifest, parts) => {
      const part = (name: string) => parts.find(({ path }) => path === name)!;
      const definition = part("definition.json");
      const text = decodeUtf8Strict(definition.body);
      expect(text).toContain(from);
      definition.body = encodeUtf8(text.replace(from, to));
      const mathHash = computeMathHash(definition.body.subarray(0, -1));
      manifest["mathHash"] = mathHash;
      manifest["requiredEventCapabilities"] = parseCanonicalRunMath(
        definition.body,
      ).requiredEventCapabilities;
      const targets = JSON.parse(
        decodeUtf8Strict(part("targets.json").body),
      ) as {
        allocation: { identity: { mathHash: string } };
      };
      targets.allocation.identity.mathHash = mathHash;
      part("targets.json").body = encodeCanonicalJsonLine(targets);
      const rounds = parseNdjson(part("events.ndjson").body);
      for (const round of rounds) round["snapshotId"] = mathHash;
      part("events.ndjson").body = encodeNdjson(rounds);
      rebuildIdentities(manifest, parts);
    });

  const find = (events: Evidence[], match: (e: Evidence) => boolean) => {
    const event = events.find(match);
    if (!event) throw new Error("fixture has no such event");
    return event;
  };
  const remove = (events: Evidence[], match: (e: Evidence) => boolean) => {
    events.splice(events.indexOf(find(events, match)), 1);
    events.forEach((event, sequence) => (event.sequence = sequence));
  };
  const converts = ({ payload }: Evidence) =>
    payload["operation"] === "symbol-convert";
  const progresses = ({ payload }: Evidence) =>
    payload["id"] === "conversion-progress" && payload["previous"] !== null;
  const grants = ({ payload }: Evidence) => {
    const previous = payload["previous"] as { value: number } | null;
    const value = payload["value"] as { value: number } | undefined;
    return (
      payload["id"] === "spins-remaining" &&
      previous !== null &&
      value !== undefined &&
      value.value > previous.value
    );
  };

  it("verifies the golden run and plays its conversions", () => {
    const verified = verifyArchive(fixture());
    if (!verified.ok) throw new Error(verified.error.message);
    const { archive } = verified;
    if (archive.kind !== "run-package") throw new Error("expected run package");
    expect(archive.math.requiredEventCapabilities).toEqual([
      "feature-transitions",
      "scoped-variables",
      "grid-transformations",
      "symbol-conversion",
    ]);
    expect(archive.math.symbolConversion).toEqual({
      marker: "M",
      sources: ["A", "B", "C", "D"],
      destination: "S",
    });
    const frames = projectRoundTimeline(archive, archive.rounds[0]!);
    const converted = frames.find(({ kind }) => kind === "grid-transformed");
    expect(converted?.title).toBe("Convert symbols to S");
  });

  it.each([
    [
      "a cell left unconverted",
      (events: Evidence[]) => {
        const { payload } = find(events, converts);
        payload["after"] = payload["before"];
      },
    ],
    ["a missing conversion", (events: Evidence[]) => remove(events, converts)],
    [
      "a wrong marker count",
      (events: Evidence[]) => {
        const { payload } = find(events, progresses);
        payload["value"] = { type: "counter", value: 12 };
      },
    ],
    ["missing progress", (events: Evidence[]) => remove(events, progresses)],
    ["missing added spins", (events: Evidence[]) => remove(events, grants)],
  ])("rejects %s", (_name, change) => {
    expect(verifyArchive(alter(change)).ok).toBe(false);
  });

  const reveals = ({ payload }: Evidence) =>
    payload["kind"] === "grid-revealed";
  it.each([
    [
      "symbols on a cell the layout leaves out",
      () =>
        redefine(
          '"rows":2},null,',
          '"rows":2},{"heights":[2,2,2,2,2],"inactive":[[0,1]]},',
        ),
      /conversion reveal disagrees with the layout/u,
    ],
    [
      "active cells left empty",
      () =>
        alter((events) => {
          const move = find(events, converts);
          const reveal = events
            .slice(0, events.indexOf(move))
            .filter(reveals)
            .at(-1)!;
          const columns = reveal.payload["columns"] as (string | null)[][];
          const positions = move.payload["positions"] as [number, number][];
          for (const [reel, row] of positions) columns[reel]![row] = null;
          remove(events, converts);
        }),
      /conversion reveal disagrees with the layout/u,
    ],
    [
      "held cells on a reveal",
      () =>
        alter((events) => {
          find(events, reveals).payload["heldCells"] = [
            { position: [0, 0], scope: "spin" },
          ];
        }),
      /conversion reveal holds cells/u,
    ],
  ])("rejects %s", (_name, tamper, message) => {
    const verified = verifyArchive(tamper());
    expect(verified.ok ? "" : verified.error.message).toMatch(message);
  });

  it("accepts a round whose layout leaves cells out", () => {
    const verified = verifyArchive(fixture());
    if (!verified.ok) throw new Error(verified.error.message);
    const { archive } = verified;
    if (archive.kind !== "run-package") throw new Error("expected run package");
    const { dimensions, symbolConversion } = archive.math;
    // A third row that the layout leaves out is empty in every recorded grid.
    const grids = ["columns", "before", "after"];
    const events = JSON.parse(
      JSON.stringify(archive.rounds[0]!["events"]),
      (key, value: unknown) =>
        grids.includes(key)
          ? (value as (string | null)[][]).map((reel) => [...reel, null])
          : value,
    ) as JsonArray;
    const taller = { reels: dimensions.reels, rows: dimensions.rows + 1 };
    const layout = {
      heights: Array.from({ length: dimensions.reels }, () => dimensions.rows),
      inactive: [],
    };
    expect(() =>
      verifySymbolConversionRound(events, symbolConversion!, taller, layout),
    ).not.toThrow();
  });

  it.each([
    "run-v8-symbol-conversion-feature-cells.tar",
    "run-v8-symbol-conversion-base-cells.tar",
  ])("verifies independent cells in %s", (filename) => {
    const verified = verifyArchive(loadRunFixture(filename));
    expect(verified.ok ? "" : verified.error.message).toBe("");
  });

  it("rejects a feature mode override that no feature uses", () => {
    const definition = new TextDecoder().decode(
      unpackTar(fixture()).find(({ path }) => path === "definition.json")!.body,
    );
    const start = definition.indexOf('[["free",');
    const end = definition.indexOf(']],[{"modeId":"free"') + 1;
    const override = definition.slice(start + 1, end);
    const extra = override.replace('["free",', '["spare",');
    const altered = `${definition.slice(0, end)},${extra}${definition.slice(end)}`;
    const parse = (text: string) => () =>
      parseCanonicalRunMath(new TextEncoder().encode(text));
    expect(parse(definition)).not.toThrow();
    expect(parse(altered)).toThrow(/symbol conversion/u);
  });

  it.each(["spin", "round"])("rejects progress in the %s scope", (scope) => {
    const altered = alter((events) => {
      const { payload } = events.filter(progresses).at(-1)!;
      payload["scope"] = scope;
      payload["previous"] = null;
    });
    expect(verifyArchive(altered).ok).toBe(false);
  });

  const setsMode = ({ payload }: Evidence) => payload["id"] === "counter-mode";
  it.each([
    [
      "the conversion counter mode",
      (events: Evidence[]) => {
        find(events, setsMode).payload["value"] = {
          type: "text",
          value: "symbol-conversion",
        };
      },
    ],
    [
      "conversion progress",
      (events: Evidence[]) => {
        const mode = find(events, setsMode);
        const progress = structuredClone(mode);
        progress.payload["id"] = "conversion-progress";
        progress.payload["value"] = { type: "counter", value: 0 };
        events.splice(events.indexOf(mode) + 1, 0, progress);
        events.forEach((event, sequence) => (event.sequence = sequence));
      },
    ],
  ])("rejects %s outside a conversion feature", (_name, change) => {
    const altered = repackWithRecomputedDigests(
      loadRunFixture("run-v8-composed-per-bucket.tar"),
      (manifest, parts) => {
        // Keep the core files: the optional reports restate the ledger.
        parts.splice(5);
        manifest["files"] = (manifest["files"] as unknown[]).slice(0, 4);
        const ledger = parts.find(({ path }) => path === "events.ndjson")!;
        const rounds = parseNdjson(ledger.body);
        const round = rounds.find((entry) =>
          (entry["events"] as Evidence[]).some(setsMode),
        )!;
        change(round["events"] as Evidence[]);
        ledger.body = encodeNdjson(rounds);
      },
    );
    const verified = verifyArchive(altered);
    expect(verified.ok ? "" : verified.error.message).toMatch(/conversion/u);
  });

  it("rejects a package without the conversion capability", () => {
    const altered = repackWithRecomputedDigests(fixture(), (manifest) => {
      manifest["requiredEventCapabilities"] = [
        "feature-transitions",
        "scoped-variables",
        "grid-transformations",
      ];
    });
    expect(verifyArchive(altered).ok).toBe(false);
  });

  it.each([
    ['"sources":["A","B","C","D"]', '"sources":["A","B","C"]'],
    ['"sources":["A","B","C","D"]', '"sources":["A","B","C","S"]'],
    ['"sources":["A","B","C","D"]', '"sources":["A","B","C","M"]'],
    ['"destination":"S"', '"destination":"Z"'],
    ['"destination":"S"', '"destination":"S","initialSpins":8'],
    ['"entryThreshold":3', '"entryThreshold":2'],
    ['"timing":"initial"', '"timing":"any"'],
    ['"from":["base"]', '"from":["other"]'],
    ['"from":["base"]', '"from":[]'],
    ['"modeId":"free","priority"', '"modeId":"missing","priority"'],
    ['"priority":10,"trigger"', '"priority":65536,"trigger"'],
    ['"priority":10,"trigger"', '"priority":1.5,"trigger"'],
  ])("rejects a definition with %s changed to %s", (from, to) => {
    const definition = new TextDecoder().decode(
      unpackTar(fixture()).find(({ path }) => path === "definition.json")!.body,
    );
    expect(definition).toContain(from);
    expect(() =>
      parseCanonicalRunMath(
        new TextEncoder().encode(definition.replace(from, to)),
      ),
    ).toThrow();
  });
});

interface TarPart {
  path: string;
  body: Uint8Array;
}

function unpackTar(archive: Uint8Array): TarPart[] {
  const parts: TarPart[] = [];
  let offset = 0;
  const decoder = new TextDecoder("utf-8");
  while (offset + USTAR_BLOCK_SIZE <= archive.length) {
    const header = archive.subarray(offset, offset + USTAR_BLOCK_SIZE);
    if (header.every((b) => b === 0)) {
      break;
    }
    const nulIdx = header.indexOf(0);
    const path = decoder.decode(
      header.subarray(0, nulIdx === -1 ? 100 : nulIdx),
    );
    const sizeText = decoder.decode(header.subarray(124, 135));
    const size = Number.parseInt(sizeText, 8);
    const bodyStart = offset + USTAR_BLOCK_SIZE;
    const body = new Uint8Array(archive.subarray(bodyStart, bodyStart + size));
    parts.push({ path, body });
    const padded = Math.ceil(size / USTAR_BLOCK_SIZE) * USTAR_BLOCK_SIZE;
    offset = bodyStart + padded;
  }
  return parts;
}

function packTar(
  parts: readonly TarPart[],
  mutateHeader?: (index: number, header: Uint8Array) => void,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (let idx = 0; idx < parts.length; idx += 1) {
    const part = parts[idx]!;
    const header = new Uint8Array(USTAR_BLOCK_SIZE);
    header.set(encodeUtf8(part.path).subarray(0, 100), 0);
    header.set(encodeUtf8("0000644\0"), 100);
    header.set(encodeUtf8("0000000\0"), 108);
    header.set(encodeUtf8("0000000\0"), 116);
    header.set(
      encodeUtf8(`${part.body.length.toString(8).padStart(11, "0")}\0`),
      124,
    );
    header.set(encodeUtf8("00000000000\0"), 136);
    header[156] = 0x30;
    header.set(encodeUtf8("ustar\0"), 257);
    header.set(encodeUtf8("00"), 263);
    header.fill(0x20, 148, 156);
    mutateHeader?.(idx, header);
    let sum = 0;
    for (let i = 0; i < USTAR_BLOCK_SIZE; i += 1) {
      sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    if (header.subarray(148, 156).every((b) => b === 0x20)) {
      header.set(encodeUtf8(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    }
    chunks.push(header, part.body);
    const padLen =
      (USTAR_BLOCK_SIZE - (part.body.length % USTAR_BLOCK_SIZE)) %
      USTAR_BLOCK_SIZE;
    if (padLen > 0) {
      chunks.push(new Uint8Array(padLen));
    }
  }
  chunks.push(new Uint8Array(2 * USTAR_BLOCK_SIZE));
  const total = chunks.reduce((acc, c) => acc + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function repackWithRecomputedDigests(
  archive: Uint8Array,
  mutate: (manifest: Record<string, unknown>, parts: TarPart[]) => void,
): Uint8Array {
  const parts = unpackTar(archive);
  const manifest = JSON.parse(
    new TextDecoder("utf-8").decode(parts[0]!.body),
  ) as Record<string, unknown>;
  mutate(manifest, parts);
  const files = manifest["files"] as Array<Record<string, unknown>>;
  for (let i = 1; i < parts.length; i += 1) {
    const fileEntry = files[i - 1];
    if (fileEntry !== undefined) {
      fileEntry["bytes"] = String(parts[i]!.body.length);
      fileEntry["sha256"] = sha256Hex(parts[i]!.body);
    }
  }
  parts[0]!.body = encodeCanonicalJsonLine(manifest as JsonObject);
  return packTar(parts);
}

function parseNdjson(bytes: Uint8Array): Record<string, unknown>[] {
  const text = new TextDecoder("utf-8").decode(bytes);
  return text
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function encodeNdjson(records: readonly Record<string, unknown>[]): Uint8Array {
  const lines = records.map((r) => encodeCanonicalJsonLine(r as JsonObject));
  const total = lines.reduce((acc, l) => acc + l.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const line of lines) {
    out.set(line, offset);
    offset += line.length;
  }
  return out;
}

describe("Golden Rust-generated archive verification", () => {
  it("verifies v1 illustrative lines-v1.tar", () => {
    const result = verifyArchive(loadFixture(V1_FIXTURE));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error(result.error.message);
    }
    expect(result.archive.kind).toBe("v1-illustrative");
    if (result.archive.kind !== "v1-illustrative") {
      throw new Error("expected v1");
    }
    expect(result.archive.version).toBe(1);
    expect(result.archive.totalWeight).toBe(4n);
    expect(result.archive.hitWeight).toBe(1n);
    expect(result.archive.weightedReturn).toBe(2_750_000n);
    expect(result.archive.eventCount).toBe(10);
    expect(result.archive.pool).toHaveLength(2);
    expect(result.archive.rounds).toHaveLength(2);
    expect(result.archive.files).toHaveLength(5);
    expect(result.report.checks.container.status).toBe("pass");
    expect(result.report.checks.digests.status).toBe("pass");
    expect(result.report.checks.canonicalJson.status).toBe("pass");
    expect(result.report.checks.identities.status).toBe("pass");
    expect(result.report.checks.distributionMath.status).toBe("pass");
    expect(result.report.checks.eventLedger.status).toBe("pass");
    expect(result.report.offlineBoundary.rustReleaseGateOnly).toContain(
      "read_run_package",
    );
  });

  const runGoldenExpectations = [
    {
      file: "run-v2-core.tar",
      version: 2,
      evaluatorVersion: 1,
      capabilities: [],
      hasDistributionHash: false,
      hasSupplements: false,
      hasMaxReturn: false,
    },
    {
      file: "run-v3-supplemented.tar",
      version: 3,
      evaluatorVersion: 1,
      capabilities: [],
      hasDistributionHash: false,
      hasSupplements: true,
      hasMaxReturn: false,
    },
    {
      file: "run-v4-max-return.tar",
      version: 4,
      evaluatorVersion: 1,
      capabilities: [],
      hasDistributionHash: false,
      hasSupplements: true,
      hasMaxReturn: true,
    },
    {
      file: "run-v5-pinned.tar",
      version: 5,
      evaluatorVersion: 1,
      capabilities: [],
      hasDistributionHash: true,
      hasSupplements: false,
      hasMaxReturn: false,
    },
    {
      file: "run-v6-fitted.tar",
      version: 6,
      evaluatorVersion: 1,
      capabilities: [],
      hasDistributionHash: true,
      hasSupplements: true,
      hasMaxReturn: false,
    },
    {
      file: "run-v7-free-spins.tar",
      version: 7,
      evaluatorVersion: 5,
      capabilities: ["feature-transitions", "scoped-variables"],
      hasDistributionHash: false,
      hasSupplements: true,
      hasMaxReturn: false,
    },
    {
      file: "run-v8-composed-per-bucket.tar",
      version: 8,
      evaluatorVersion: 8,
      capabilities: [
        "feature-transitions",
        "scoped-variables",
        "grid-transformations",
        "locked-coins",
      ],
      hasDistributionHash: false,
      hasSupplements: true,
      hasMaxReturn: false,
    },
  ] as const;

  for (const spec of runGoldenExpectations) {
    it(`verifies real Rust golden fixture ${spec.file} (v${spec.version})`, () => {
      const bytes = loadRunFixture(spec.file);
      expect(bytes.length).toBeLessThan(32 * 1024);
      const result = verifyArchive(bytes);
      expect(
        result.ok,
        result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
      ).toBe(true);
      if (!result.ok || result.archive.kind !== "run-package") {
        throw new Error("expected verified run-package");
      }
      const archive = result.archive;
      expect(archive.version).toBe(spec.version);
      expect(archive.packageKind).toBe("verified");
      expect(archive.math.evaluatorVersion).toBe(spec.evaluatorVersion);
      expect(archive.requiredEventCapabilities).toEqual(spec.capabilities);
      expect(shareEquals(archive.odds.totalMass, ONE_SHARE)).toBe(true);
      expect(archive.seedShortfalls).toEqual([]);
      expect(archive.distributionHash !== undefined).toBe(
        spec.hasDistributionHash,
      );
      expect(archive.maximumReturn !== undefined).toBe(spec.hasMaxReturn);
      expect(result.report.checks.container.status).toBe("pass");
      expect(result.report.checks.digests.status).toBe("pass");
      expect(result.report.checks.canonicalJson.status).toBe("pass");
      expect(result.report.checks.identities.status).toBe("pass");
      expect(result.report.checks.distributionMath.status).toBe("pass");
      expect(result.report.checks.supplements.status).toBe(
        spec.hasSupplements ? "pass" : "skipped",
      );
      expect(result.report.checks.eventLedger.status).toBe("pass");
    });
  }
});

describe("Adversarial mutation rejection across v1 and v2-v8", () => {
  it("rejects container, digest, and size-guard tampering", () => {
    const v2 = loadRunFixture("run-v2-core.tar");

    // maxArchiveBytes guard
    const tooBig = verifyArchive(v2, { maxArchiveBytes: v2.length - 1 });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) {
      expect(tooBig.error.stage).toBe("container");
    }

    // Corrupt TAR checksum
    const badCksum = new Uint8Array(v2);
    badCksum[148] = badCksum[148] === 0x30 ? 0x31 : 0x30;
    const resCksum = verifyArchive(badCksum);
    expect(resCksum.ok).toBe(false);
    if (!resCksum.ok) {
      expect(resCksum.error.stage).toBe("container");
    }

    // Trailing byte
    const trailing = new Uint8Array(v2.length + 1);
    trailing.set(v2);
    const resTrail = verifyArchive(trailing);
    expect(resTrail.ok).toBe(false);
    if (!resTrail.ok) {
      expect(resTrail.error.stage).toBe("container");
    }

    // Digest mismatch (mutate definition without updating manifest digest)
    const parts = unpackTar(v2);
    const mutatedDef = new Uint8Array(parts[1]!.body);
    mutatedDef[0] = mutatedDef[0]! ^ 1;
    parts[1]!.body = mutatedDef;
    const badDigest = packTar(parts);
    const resDigest = verifyArchive(badDigest);
    expect(resDigest.ok).toBe(false);
    if (!resDigest.ok) {
      expect(resDigest.error.stage).toBe("digests");
    }
  });

  it("rejects identity hash mismatches (mathHash, planHash, runHash, distributionHash, checkpointSha256)", () => {
    const v2 = loadRunFixture("run-v2-core.tar");
    const v5 = loadRunFixture("run-v5-pinned.tar");
    const v6 = loadRunFixture("run-v6-fitted.tar");
    const v3 = loadRunFixture("run-v3-supplemented.tar");

    // mathHash mismatch
    const badMath = repackWithRecomputedDigests(v2, (m) => {
      m["mathHash"] = "0".repeat(64);
    });
    const rMath = verifyArchive(badMath);
    expect(rMath.ok).toBe(false);
    if (!rMath.ok) expect(rMath.error.stage).toBe("identities");

    // planHash mismatch
    const badPlan = repackWithRecomputedDigests(v2, (m) => {
      m["planHash"] = "0".repeat(64);
    });
    const rPlan = verifyArchive(badPlan);
    expect(rPlan.ok).toBe(false);
    if (!rPlan.ok) expect(rPlan.error.stage).toBe("identities");

    // runHash mismatch
    const badRun = repackWithRecomputedDigests(v2, (m) => {
      m["runHash"] = "0".repeat(64);
    });
    const rRun = verifyArchive(badRun);
    expect(rRun.ok).toBe(false);
    if (!rRun.ok) expect(rRun.error.stage).toBe("identities");

    // v5 distributionHash mismatch
    const badDistV5 = repackWithRecomputedDigests(v5, (m) => {
      m["distributionHash"] = "0".repeat(64);
    });
    const rDistV5 = verifyArchive(badDistV5);
    expect(rDistV5.ok).toBe(false);
    if (!rDistV5.ok) expect(rDistV5.error.stage).toBe("identities");

    // v6 distributionHash mismatch when priority edited in targets.json
    const badDistV6 = repackWithRecomputedDigests(v6, (_m, parts) => {
      const targets = parseCanonicalJsonObject(parts[2]!.body);
      const clone = JSON.parse(JSON.stringify(targets)) as {
        diversityFits: Record<
          string,
          { preferences: { priorities: Record<string, number> } }
        >;
      };
      clone.diversityFits["2000000"]!.preferences.priorities["symbols"] = 5;
      parts[2]!.body = encodeCanonicalJsonLine(clone);
    });
    const rDistV6 = verifyArchive(badDistV6);
    expect(rDistV6.ok).toBe(false);
    if (!rDistV6.ok) expect(rDistV6.error.stage).toBe("identities");

    // replay-evidence.json checkpointSha256 tampering
    const badReplay = repackWithRecomputedDigests(v3, (_m, parts) => {
      const replayPart = parts.find((p) => p.path === "replay-evidence.json")!;
      const obj = JSON.parse(
        new TextDecoder("utf-8").decode(replayPart.body),
      ) as Record<string, unknown>;
      obj["checkpointSha256"] = "0".repeat(64);
      replayPart.body = encodeCanonicalJsonLine(obj as JsonObject);
    });
    const rReplay = verifyArchive(badReplay);
    expect(rReplay.ok).toBe(false);
    if (!rReplay.ok) expect(rReplay.error.stage).toBe("supplements");

    // math-report.json tampering
    const badMathReport = repackWithRecomputedDigests(v3, (_m, parts) => {
      const reportPart = parts.find((p) => p.path === "math-report.json")!;
      const obj = JSON.parse(
        new TextDecoder("utf-8").decode(reportPart.body),
      ) as { odds: Record<string, unknown> };
      obj.odds["roundCount"] = 999;
      reportPart.body = encodeCanonicalJsonLine(obj as unknown as JsonObject);
    });
    const rMathReport = verifyArchive(badMathReport);
    expect(rMathReport.ok).toBe(false);
    if (!rMathReport.ok) expect(rMathReport.error.stage).toBe("supplements");
  });

  it("rejects version, capability, rational distribution, and event ledger tampering", () => {
    const v2 = loadRunFixture("run-v2-core.tar");
    const v4 = loadRunFixture("run-v4-max-return.tar");
    const v6 = loadRunFixture("run-v6-fitted.tar");
    const v8 = loadRunFixture("run-v8-composed-per-bucket.tar");

    // Wrong archiveVersion (v2 relabeled as v3)
    const wrongVer = repackWithRecomputedDigests(v2, (m) => {
      m["version"] = 3;
    });
    expect(verifyArchive(wrongVer).ok).toBe(false);

    // Stripped capability on v8
    const missingCap = repackWithRecomputedDigests(v8, (m) => {
      m["requiredEventCapabilities"] = [
        "feature-transitions",
        "scoped-variables",
        "grid-transformations",
      ];
    });
    const rCap = verifyArchive(missingCap);
    expect(rCap.ok).toBe(false);
    if (!rCap.ok) expect(rCap.error.stage).toBe("identities");

    // Tampered maximumReturn policy
    const badPolicy = repackWithRecomputedDigests(v4, (m) => {
      const mr = m["maximumReturn"] as { policy: { kind: string } };
      mr.policy.kind = "natural-limit";
    });
    const rPol = verifyArchive(badPolicy);
    expect(rPol.ok).toBe(false);
    if (!rPol.ok) expect(rPol.error.stage).toBe("identities");

    // Tampered pool weight breaking exact rational sum
    const badWeight = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rows = parseNdjson(parts[3]!.body);
      rows[0]!["weight"] = { numerator: "1", denominator: "999" };
      parts[3]!.body = encodeNdjson(rows);
    });
    const rWeight = verifyArchive(badWeight);
    expect(rWeight.ok).toBe(false);
    if (!rWeight.ok) expect(rWeight.error.stage).toBe("distributionMath");

    // Tampered fitted weight in v6 preserving bucket sum fails the diversity fit unit check
    const badFitWeight = repackWithRecomputedDigests(v6, (_m, parts) => {
      const targets = JSON.parse(decodeUtf8Strict(parts[2]!.body)) as {
        diversityFits: Record<string, { units: Record<string, number> }>;
      };
      const [fitPayout, fitData] = Object.entries(targets.diversityFits)[0]!;
      const [ordA, ordB] = Object.keys(fitData.units).map(Number);
      const rows = parseNdjson(parts[3]!.body);
      const rowA = rows.find(
        (r) => r["payout"] === fitPayout && r["ordinal"] === ordA,
      )!;
      const rowB = rows.find(
        (r) => r["payout"] === fitPayout && r["ordinal"] === ordB,
      )!;
      const wA = rowA["weight"] as { numerator: string; denominator: string };
      const wB = rowB["weight"] as { numerator: string; denominator: string };
      const commonDen = BigInt(wA.denominator) * BigInt(wB.denominator) * 2n;
      const aScaled = BigInt(wA.numerator) * BigInt(wB.denominator) * 2n;
      const bScaled = BigInt(wB.numerator) * BigInt(wA.denominator) * 2n;
      const nextA = makeShare(aScaled + 1n, commonDen);
      const nextB = makeShare(bScaled - 1n, commonDen);
      rowA["weight"] = {
        numerator: nextA.numerator.toString(),
        denominator: nextA.denominator.toString(),
      };
      rowB["weight"] = {
        numerator: nextB.numerator.toString(),
        denominator: nextB.denominator.toString(),
      };
      parts[3]!.body = encodeNdjson(rows);
    });
    const rFit = verifyArchive(badFitWeight);
    expect(rFit.ok).toBe(false);
    if (!rFit.ok) {
      expect(rFit.error.stage).toBe("distributionMath");
      expect(rFit.error.message).toMatch(
        /pool row differs from diversity fit weights/,
      );
    }

    // Tampered round total in events.ndjson on v8: first caught by replay-evidence.json eventsSha256...
    const badTotalStaleReplay = repackWithRecomputedDigests(v8, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      rounds[0]!["total"] = "999999999";
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rTotalStale = verifyArchive(badTotalStaleReplay);
    expect(rTotalStale.ok).toBe(false);
    if (!rTotalStale.ok) expect(rTotalStale.error.stage).toBe("supplements");

    // ...and even if replay-evidence.json is forged to match, eventLedger still rejects it.
    const badTotalForgedReplay = repackWithRecomputedDigests(
      v8,
      (_m, parts) => {
        const rounds = parseNdjson(parts[4]!.body);
        rounds[0]!["total"] = "999999999";
        parts[4]!.body = encodeNdjson(rounds);
        const replayPart = parts.find(
          (p) => p.path === "replay-evidence.json",
        )!;
        const replayObj = JSON.parse(
          new TextDecoder("utf-8").decode(replayPart.body),
        ) as Record<string, unknown>;
        replayObj["eventsSha256"] = sha256Hex(parts[4]!.body);
        replayPart.body = encodeCanonicalJsonLine(replayObj as JsonObject);
      },
    );
    const rTotalForged = verifyArchive(badTotalForgedReplay);
    expect(rTotalForged.ok).toBe(false);
    if (!rTotalForged.ok) expect(rTotalForged.error.stage).toBe("eventLedger");

    // Missing round in events.ndjson
    const missingRound = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      rounds.pop();
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rMissing = verifyArchive(missingRound);
    expect(rMissing.ok).toBe(false);
    if (!rMissing.ok) expect(rMissing.error.stage).toBe("eventLedger");

    // Tampered runningTotal in events.ndjson
    const badRunningTotal = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const events = rounds[0]!["events"] as Array<Record<string, unknown>>;
      events[0]!["runningTotal"] = "1";
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rRunTotal = verifyArchive(badRunningTotal);
    expect(rRunTotal.ok).toBe(false);
    if (!rRunTotal.ok) expect(rRunTotal.error.stage).toBe("eventLedger");

    // Verified archive disclosing a seed shortfall must be rejected
    const badShortfall = repackWithRecomputedDigests(v2, (m) => {
      m["seedShortfalls"] = [
        {
          scope: "exact",
          lower: "0",
          upper: "0",
          required: "5",
          actual: "1",
        },
      ];
    });
    const rShortfall = verifyArchive(badShortfall);
    expect(rShortfall.ok).toBe(false);
    if (!rShortfall.ok) expect(rShortfall.error.stage).toBe("distributionMath");

    // Undeclared capability event injected into v2
    const badEventCap = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const events = rounds[0]!["events"] as Array<Record<string, unknown>>;
      events.splice(1, 0, {
        sequence: 1,
        modePath: ["base", "bonus"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "feature-entered" },
      });
      for (let i = 0; i < events.length; i += 1) {
        events[i]!["sequence"] = i;
      }
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rEventCap = verifyArchive(badEventCap);
    expect(rEventCap.ok).toBe(false);
    if (!rEventCap.ok) expect(rEventCap.error.stage).toBe("eventLedger");

    // Noncanonical JSON inside archive (whitespace / duplicate unicode-escaped key / float)
    for (const [oldText, newText] of [
      ['"version":2', '"version":2.0'],
      ['"version":2', '"version":2,"vers\\u0069on":2'],
      ['"version":2', '"version": 2'],
    ] as const) {
      const parts = unpackTar(v2);
      const text = new TextDecoder("utf-8").decode(parts[0]!.body);
      expect(text).toContain(oldText);
      parts[0]!.body = encodeUtf8(text.replace(oldText, newText));
      const res = verifyArchive(packTar(parts));
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.stage).toBe("canonicalJson");
    }
  });

  it("rejects v1 event ledger and stop/grid tampering and preserves skipped supplements on failure", () => {
    const v1 = loadFixture(V1_FIXTURE);
    const badStop = repackWithRecomputedDigests(v1, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const events = rounds[0]!["events"] as Array<{
        payload: { stops?: number[] };
      }>;
      events[1]!.payload.stops![0] = 1;
      parts[4]!.body = encodeNdjson(rounds);
    });
    const res = verifyArchive(badStop);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.stage).toBe("eventLedger");
      expect(res.report.checks.distributionMath.status).toBe("pass");
      expect(res.report.checks.supplements.status).toBe("skipped");
      expect(res.report.checks.eventLedger.status).toBe("fail");
    }
  });
});

/**
 * Helper to rebuild targets-derived cryptographic identities (`planHash`, `runHash`,
 * `distributionHash`, `checkpoint.runHash`, `replay-evidence.json`, and file digests)
 * after mutating a valid fixture so adversarial tests reach the intended verification check.
 */
function rebuildIdentities(
  manifest: Record<string, unknown>,
  parts: TarPart[],
): void {
  const targets = JSON.parse(
    new TextDecoder("utf-8").decode(parts[2]!.body),
  ) as {
    allocation: {
      version: number;
      identity: {
        mathHash: string;
        roundVersion: number;
        evaluatorVersion: number;
        streamVersion: number;
        cap: string;
      };
      exacts: Array<{
        payout: string;
        probability: { numerator: string; denominator: string };
        minima: {
          distinctSeeds: number;
          grids: number;
          patterns: number;
          experiences: number;
        };
      }>;
      ranges: Array<{
        target: {
          lower: string;
          upper: string;
          probability: { numerator: string; denominator: string };
          mean: { numerator: string; denominator: string } | null;
          minima: {
            distinctSeeds: number;
            grids: number;
            patterns: number;
            experiences: number;
          };
          rangeMinima: {
            distinctSeeds: number;
            grids: number;
            patterns: number;
            experiences: number;
          };
        };
        allocatedKeys: string[];
      }>;
      hitRate: { numerator: string; denominator: string };
      rtp: { numerator: string; denominator: string };
    };
    settings: {
      seedPrefix: number[];
      seedBudget: number;
      evidenceSeeds: number;
      enumerationLimit: number;
      maxRetained: number;
      retentionPolicy?: "global-limit" | "per-bucket";
    };
    checkpoint: {
      runHash: string;
      ranges: Array<{ start: number; end: number }>;
      retainedOrdinals: number[];
      unclassifiedAttempts?: number;
      maximumReturn?: {
        policy: { version: 1; kind: MaximumReturnPolicyKind };
        atOrAboveLimit: number;
        overLimit: number;
        clipped: number;
        excluded: number;
        rawMaximum: string | null;
        creditedMaximum: string | null;
      };
    };
    patternPins?: Record<string, Record<string, number>>;
    diversityFits?: Record<
      string,
      {
        preferences: {
          priorities: Record<string, number>;
          experienceMinima: Record<string, number>;
        };
        units: Record<string, number>;
      }
    >;
  };

  const toShare = (s: { numerator: string; denominator: string }) => ({
    numerator: BigInt(s.numerator),
    denominator: BigInt(s.denominator),
  });
  const alloc: FrozenAllocation = {
    version: targets.allocation.version,
    identity: {
      ...targets.allocation.identity,
      cap: BigInt(targets.allocation.identity.cap),
    },
    exacts: targets.allocation.exacts.map((e) => ({
      payout: BigInt(e.payout),
      probability: toShare(e.probability),
      minima: e.minima,
    })),
    ranges: targets.allocation.ranges.map((r) => ({
      target: {
        lower: BigInt(r.target.lower),
        upper: BigInt(r.target.upper),
        probability: toShare(r.target.probability),
        mean: r.target.mean === null ? null : toShare(r.target.mean),
        minima: r.target.minima,
        rangeMinima: r.target.rangeMinima,
      },
      allocatedKeys: r.allocatedKeys.map((k) => BigInt(k)),
    })),
    hitRate: toShare(targets.allocation.hitRate),
    rtp: toShare(targets.allocation.rtp),
  };
  const settings: GenerationSettings = {
    ...targets.settings,
    retentionPolicy: targets.settings.retentionPolicy ?? "global-limit",
  };
  const planHash = computePlanHash(alloc);
  const runHash = computeRunHash(planHash, settings);
  targets.checkpoint.runHash = runHash;
  manifest["planHash"] = planHash;
  manifest["runHash"] = runHash;

  const pins: PatternPins = new Map(
    Object.entries(targets.patternPins ?? {}).map(([k, inner]) => [
      BigInt(k),
      new Map(Object.entries(inner)),
    ]),
  );
  const fits: DiversityFits = new Map(
    Object.entries(targets.diversityFits ?? {}).map(([k, fit]) => [
      BigInt(k),
      {
        preferences: {
          priorities: new Map(
            Object.entries(fit.preferences.priorities) as [
              DiversityFamily,
              number,
            ][],
          ),
          experienceMinima: new Map(
            Object.entries(fit.preferences.experienceMinima),
          ),
        },
        units: new Map(
          Object.entries(fit.units).map(([ord, u]) => [Number(ord), u]),
        ),
      },
    ]),
  );
  const distHash = computeDistributionHash(runHash, pins, fits);
  if (distHash !== undefined) {
    manifest["distributionHash"] = distHash;
  } else {
    delete manifest["distributionHash"];
  }

  parts[2]!.body = encodeCanonicalJsonLine(targets);

  const replayPart = parts.find((p) => p.path === "replay-evidence.json");
  if (replayPart !== undefined) {
    const ckpt: Checkpoint = {
      runHash,
      ranges: targets.checkpoint.ranges,
      retainedOrdinals: targets.checkpoint.retainedOrdinals,
      unclassifiedAttempts: targets.checkpoint.unclassifiedAttempts ?? 0,
      maximumReturn:
        targets.checkpoint.maximumReturn === undefined
          ? undefined
          : {
              ...targets.checkpoint.maximumReturn,
              rawMaximum:
                targets.checkpoint.maximumReturn.rawMaximum === null
                  ? null
                  : BigInt(targets.checkpoint.maximumReturn.rawMaximum),
              creditedMaximum:
                targets.checkpoint.maximumReturn.creditedMaximum === null
                  ? null
                  : BigInt(targets.checkpoint.maximumReturn.creditedMaximum),
            },
    };
    const replayObj = JSON.parse(
      new TextDecoder("utf-8").decode(replayPart.body),
    ) as Record<string, unknown>;
    replayObj["checkpointSha256"] = computeCheckpointSha256(ckpt);
    replayObj["eventsSha256"] = sha256Hex(parts[4]!.body);
    replayObj["roundCount"] = (
      manifest["odds"] as { roundCount: number }
    ).roundCount;
    replayObj["eventCount"] = (
      manifest["odds"] as { eventCount: number }
    ).eventCount;
    replayPart.body = encodeCanonicalJsonLine(replayObj as JsonObject);
  }
}

describe("Adversarial review-finding regression tests", () => {
  it("Finding 1: rejects empty patternPins inner maps, unallocated pin/fit keys, and excess pin cardinality", () => {
    const v5 = loadRunFixture("run-v5-pinned.tar");
    const v6 = loadRunFixture("run-v6-fitted.tar");

    // 1a. Empty inner map in patternPins
    const emptyInner = repackWithRecomputedDigests(v5, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as { patternPins: Record<string, Record<string, number>> };
      const firstKey = Object.keys(targets.patternPins)[0]!;
      targets.patternPins[firstKey] = {};
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rEmptyInner = verifyArchive(emptyInner);
    expect(rEmptyInner.ok).toBe(false);
    if (!rEmptyInner.ok) {
      expect(rEmptyInner.error.stage).toBe("canonicalJson");
      expect(rEmptyInner.error.message).toMatch(
        /pattern pins must be nonempty/,
      );
    }

    // 1b. Unallocated payout key in patternPins (with valid distributionHash)
    const unallocPin = repackWithRecomputedDigests(v5, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as { patternPins: Record<string, Record<string, number>> };
      targets.patternPins["999999999"] = { deadbeef: 5000 };
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rUnallocPin = verifyArchive(unallocPin);
    expect(rUnallocPin.ok).toBe(false);
    if (!rUnallocPin.ok) {
      expect(rUnallocPin.error.stage).toBe("distributionMath");
      expect(rUnallocPin.error.message).toMatch(
        /pattern pins reference unallocated/,
      );
    }

    // 1c. Unallocated payout key in diversityFits (with valid distributionHash)
    const unallocFit = repackWithRecomputedDigests(v6, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        diversityFits: Record<
          string,
          {
            preferences: {
              priorities: Record<string, number>;
              experienceMinima: Record<string, number>;
            };
            units: Record<string, number>;
          }
        >;
      };
      targets.diversityFits["999999999"] = {
        preferences: { priorities: { symbols: 1 }, experienceMinima: {} },
        units: { "0": 1_000_000 },
      };
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rUnallocFit = verifyArchive(unallocFit);
    expect(rUnallocFit.ok).toBe(false);
    if (!rUnallocFit.ok) {
      expect(rUnallocFit.error.stage).toBe("distributionMath");
      expect(rUnallocFit.error.message).toMatch(
        /diversity fits reference unallocated/,
      );
    }

    // 1d. Pinned-only bucket where pins.size > bucketRows.length
    const tooManyPins = repackWithRecomputedDigests(v5, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as { patternPins: Record<string, Record<string, number>> };
      const firstKey = Object.keys(targets.patternPins)[0]!;
      const rows = parseNdjson(parts[3]!.body).filter(
        (r) => r["payout"] === firstKey,
      );
      const many: Record<string, number> = {};
      for (let i = 0; i <= rows.length; i += 1) {
        many[`fp-${i}`] = 1;
      }
      targets.patternPins[firstKey] = many;
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rTooManyPins = verifyArchive(tooManyPins);
    expect(rTooManyPins.ok).toBe(false);
    if (!rTooManyPins.ok) {
      expect(rTooManyPins.error.stage).toBe("distributionMath");
      expect(rTooManyPins.error.message).toMatch(
        /pinned patterns exceed retained seeds/,
      );
    }

    // 1e. Pinned+fitted bucket where pins.size > bucketRows.length - fit.units.size
    const tooManyFitPins = repackWithRecomputedDigests(v6, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        patternPins?: Record<string, Record<string, number>>;
        diversityFits: Record<string, { units: Record<string, number> }>;
      };
      const fitKey = Object.keys(targets.diversityFits)[0]!;
      const rows = parseNdjson(parts[3]!.body).filter(
        (r) => r["payout"] === fitKey,
      );
      const fitUnitCount = Object.keys(
        targets.diversityFits[fitKey]!.units,
      ).length;
      const pinnedSlots = rows.length - fitUnitCount;
      const excessPins: Record<string, number> = {};
      for (let i = 0; i <= pinnedSlots; i += 1) {
        excessPins[`excess-${i}`] = 1;
      }
      targets.patternPins = targets.patternPins ?? {};
      targets.patternPins[fitKey] = excessPins;
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rTooManyFitPins = verifyArchive(tooManyFitPins);
    expect(rTooManyFitPins.ok).toBe(false);
    if (!rTooManyFitPins.ok) {
      expect(rTooManyFitPins.error.stage).toBe("distributionMath");
      expect(rTooManyFitPins.error.message).toMatch(
        /pinned patterns exceed pinned seeds/,
      );
    }
  });

  it("Finding 2: rejects scanned-range ordinal overrun and unsaturated/over-cap v8 per-bucket checkpoints", () => {
    const v8 = loadRunFixture("run-v8-composed-per-bucket.tar");

    // 2a. Retained ordinal >= checkpoint.ranges[0].end (even when < settings.seedBudget)
    const ordinalPastRangeEnd = repackWithRecomputedDigests(v8, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        settings: { seedBudget: number };
        checkpoint: {
          ranges: Array<{ start: number; end: number }>;
          retainedOrdinals: number[];
        };
      };
      const maxOrd = Math.max(...targets.checkpoint.retainedOrdinals);
      targets.settings.seedBudget = Math.max(
        targets.settings.seedBudget,
        maxOrd + 100,
      );
      targets.checkpoint.ranges = [{ start: 0, end: maxOrd }];
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rOrdPast = verifyArchive(ordinalPastRangeEnd);
    expect(rOrdPast.ok).toBe(false);
    if (!rOrdPast.ok) {
      expect(rOrdPast.error.stage).toBe("identities");
      expect(rOrdPast.error.message).toMatch(
        /incomplete or noncanonical checkpoint/,
      );
    }

    // 2b. Early-stopped v8 per-bucket checkpoint with retainedOrdinals.length < maxRetained
    const unsaturatedCount = repackWithRecomputedDigests(v8, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        settings: { seedBudget: number; maxRetained: number };
        checkpoint: {
          ranges: Array<{ start: number; end: number }>;
          retainedOrdinals: number[];
        };
      };
      const maxOrd = Math.max(...targets.checkpoint.retainedOrdinals);
      targets.settings.seedBudget = Math.max(
        targets.settings.seedBudget,
        maxOrd + 50,
      );
      targets.settings.maxRetained =
        targets.checkpoint.retainedOrdinals.length + 5;
      targets.checkpoint.ranges = [{ start: 0, end: maxOrd + 1 }];
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rUnsatCount = verifyArchive(unsaturatedCount);
    expect(rUnsatCount.ok).toBe(false);
    if (!rUnsatCount.ok) {
      expect(rUnsatCount.error.stage).toBe("identities");
      expect(rUnsatCount.error.message).toMatch(
        /incomplete or noncanonical checkpoint/,
      );
    }

    // 2c. Per-bucket cap violation: bucket "0" has 2 rows while its deterministic cap is 1 (caps = [1, 1, 2])
    const overCap = repackWithRecomputedDigests(v8, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        allocation: {
          exacts: Array<{
            payout: string;
            minima: { distinctSeeds: number };
          }>;
        };
        settings: {
          seedPrefix: number[];
          seedBudget: number;
          maxRetained: number;
        };
        checkpoint: {
          ranges: Array<{ start: number; end: number }>;
          retainedOrdinals: number[];
        };
      };
      const rows = parseNdjson(parts[3]!.body);
      const zeroRow = rows[0]!;
      const extraSeed = [
        ...targets.settings.seedPrefix,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        8,
      ];
      zeroRow["weight"] = { numerator: "1", denominator: "6" };
      rows.splice(1, 0, {
        ordinal: 8,
        payout: "0",
        seed: extraSeed,
        weight: { numerator: "1", denominator: "6" },
      });
      parts[3]!.body = encodeNdjson(rows);

      targets.settings.maxRetained = 4;
      targets.checkpoint.ranges = [
        { start: 0, end: targets.settings.seedBudget },
      ];
      targets.checkpoint.retainedOrdinals = [2, 7, 8, 9];
      // Give bucket "29000000" a floor of 2 -> caps = [1, 1, 2], while bucket "0" has 2 rows!
      targets.allocation.exacts[2]!.minima.distinctSeeds = 2;
      m["kind"] = "development";
      (m["odds"] as { roundCount: number }).roundCount = 4;
      m["seedShortfalls"] = [
        {
          scope: "exact",
          lower: "29000000",
          upper: "29000000",
          required: "2",
          actual: "1",
        },
      ];
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rOverCap = verifyArchive(overCap);
    expect(rOverCap.ok).toBe(false);
    if (!rOverCap.ok) {
      expect(rOverCap.error.stage).toBe("distributionMath");
      expect(rOverCap.error.message).toMatch(
        /exceeds per-bucket retention cap/,
      );
    }
  });

  it("Finding 3: enforces award-applied delta, hard-cap termination, and maximumReturn aggregate/observed invariants", () => {
    const v2 = loadRunFixture("run-v2-core.tar");
    const v4 = loadRunFixture("run-v4-max-return.tar");

    // 3a. Legacy v2: award-applied with delta < requested even though prevTotal + requested < cap
    const badDelta = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const winRound = rounds.find((r) => BigInt(r["total"] as string) > 0n)!;
      const events = winRound["events"] as Array<Record<string, unknown>>;
      const awardEv = events.find(
        (e) => (e["payload"] as { kind: string }).kind === "award-applied",
      )!;
      const payload = awardEv["payload"] as { requested: string };
      payload.requested = (BigInt(payload.requested) + 1n).toString();
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rBadDelta = verifyArchive(badDelta);
    expect(rBadDelta.ok).toBe(false);
    if (!rBadDelta.ok) {
      expect(rBadDelta.error.stage).toBe("eventLedger");
      expect(rBadDelta.error.message).toMatch(
        /delta disagrees with cap settlement/,
      );
    }

    // 3b. Legacy v2: hard-cap reason when runningTotal < cap
    const spuriousHardCap = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const events = rounds[0]!["events"] as Array<{
        payload: { kind: string; reason?: string };
      }>;
      events[events.length - 1]!.payload.reason = "hard-cap";
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rSpuriousCap = verifyArchive(spuriousHardCap);
    expect(rSpuriousCap.ok).toBe(false);
    if (!rSpuriousCap.ok) {
      expect(rSpuriousCap.error.stage).toBe("eventLedger");
      expect(rSpuriousCap.error.message).toMatch(/invalid hard-cap completion/);
    }

    // 3c. Legacy v2: reaching cap via award-applied must immediately end with hard-cap (not finished, and no extra event)
    const mutateToCapRound = (
      completionReason: "finished" | "hard-cap",
      insertExtraEventAfterAward: boolean,
    ) =>
      repackWithRecomputedDigests(v2, (m, parts) => {
        const targets = JSON.parse(
          new TextDecoder("utf-8").decode(parts[2]!.body),
        ) as { allocation: { identity: { cap: string } } };
        const rounds = parseNdjson(parts[4]!.body);
        const winRound = rounds.reduce((best, r) =>
          BigInt(r["total"] as string) > BigInt(best["total"] as string)
            ? r
            : best,
        );
        const winTotal = winRound["total"] as string;
        // Set allocation cap and all rounds' rules.cap to winTotal
        targets.allocation.identity.cap = winTotal;
        for (const r of rounds) {
          (r["rules"] as { cap: string }).cap = winTotal;
          const evs = r["events"] as Array<Record<string, unknown>>;
          if (r["total"] === winTotal) {
            if (insertExtraEventAfterAward) {
              const last = evs.pop()!;
              evs.push({
                sequence: evs.length,
                modePath: (last["modePath"] as string[]).slice(),
                delta: "0",
                runningTotal: winTotal,
                payload: { kind: "spin-started" },
              });
              last["sequence"] = evs.length;
              evs.push(last);
              const odds = m["odds"] as { eventCount: number };
              odds.eventCount += 1;
            }
            (evs[evs.length - 1]!["payload"] as { reason: string }).reason =
              completionReason;
          }
        }
        parts[2]!.body = encodeCanonicalJsonLine(targets);
        parts[4]!.body = encodeNdjson(rounds);
        rebuildIdentities(m, parts);
      });

    // Valid legacy hard-cap round passes!
    const validHardCap = verifyArchive(mutateToCapRound("hard-cap", false));
    expect(
      validHardCap.ok,
      validHardCap.ok ? "" : validHardCap.error.message,
    ).toBe(true);

    // Reaching cap and ending with "finished" fails!
    const capWithFinished = verifyArchive(mutateToCapRound("finished", false));
    expect(capWithFinished.ok).toBe(false);
    if (!capWithFinished.ok) {
      expect(capWithFinished.error.stage).toBe("eventLedger");
      expect(capWithFinished.error.message).toMatch(/must end with hard-cap/);
    }

    // Reaching cap and emitting an extra event before round-completed fails!
    const capWithExtraEvent = verifyArchive(mutateToCapRound("hard-cap", true));
    expect(capWithExtraEvent.ok).toBe(false);
    if (!capWithExtraEvent.ok) {
      expect(capWithExtraEvent.error.stage).toBe("eventLedger");
      expect(capWithExtraEvent.error.message).toMatch(
        /must complete with hard-cap immediately/,
      );
    }

    // 3d. v4 maximumReturn aggregate policy invariant violation: excluded > 0 on capped-continuation
    const badMrPolicyStats = repackWithRecomputedDigests(v4, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        checkpoint: { maximumReturn: Record<string, unknown> };
      };
      const mr = m["maximumReturn"] as Record<string, unknown>;
      mr["excluded"] = 1;
      targets.checkpoint.maximumReturn["excluded"] = 1;
      parts[2]!.body = encodeCanonicalJsonLine(
        targets as unknown as JsonObject,
      );
      rebuildIdentities(m, parts);
    });
    const rBadMrPolicy = verifyArchive(badMrPolicyStats);
    expect(rBadMrPolicy.ok).toBe(false);
    if (!rBadMrPolicy.ok) {
      expect(rBadMrPolicy.error.stage).toBe("distributionMath");
      expect(rBadMrPolicy.error.message).toMatch(/maximumReturn statistics/);
    }

    // 3e. v4 maximumReturn observed pool lower-bound violation: rawMaximum < observed pool rawAward
    const badMrObserved = repackWithRecomputedDigests(v4, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        checkpoint: { maximumReturn: Record<string, unknown> };
      };
      const mr = m["maximumReturn"] as Record<string, unknown>;
      mr["rawMaximum"] = "0";
      mr["creditedMaximum"] = "0";
      targets.checkpoint.maximumReturn["rawMaximum"] = "0";
      targets.checkpoint.maximumReturn["creditedMaximum"] = "0";
      parts[2]!.body = encodeCanonicalJsonLine(
        targets as unknown as JsonObject,
      );
      rebuildIdentities(m, parts);
    });
    const rBadMrObserved = verifyArchive(badMrObserved);
    expect(rBadMrObserved.ok).toBe(false);
    if (!rBadMrObserved.ok) {
      expect(rBadMrObserved.error.stage).toBe("distributionMath");
      expect(rBadMrObserved.error.message).toMatch(
        /disagree with observed pool/,
      );
    }
  });

  it("rejects natural-limit archives whose rawMaximum disagrees with creditedMaximum", () => {
    const v4 = loadRunFixture("run-v4-max-return.tar");
    const buildNaturalLimit = (rawMaximum: string, creditedMaximum: string) =>
      repackWithRecomputedDigests(v4, (m, parts) => {
        const def = JSON.parse(decodeUtf8Strict(parts[1]!.body)) as unknown[];
        (def[2] as { kind: string }).kind = "natural-limit";
        const defLine = encodeUtf8(`${JSON.stringify(def)}\n`);
        parts[1]!.body = defLine;
        const newMathHash = computeMathHash(
          defLine.subarray(0, defLine.length - 1),
        );
        m["mathHash"] = newMathHash;

        const targets = JSON.parse(decodeUtf8Strict(parts[2]!.body)) as {
          allocation: {
            identity: { mathHash: string };
            exacts: Array<{ payout: string }>;
            rtp: { numerator: string; denominator: string };
          };
          checkpoint: { maximumReturn: Record<string, unknown> };
        };
        targets.allocation.identity.mathHash = newMathHash;
        targets.allocation.exacts[2]!.payout = "5000000";
        targets.allocation.rtp = { numerator: "7", denominator: "4" };
        const mrStats = {
          policy: { version: 1, kind: "natural-limit" },
          atOrAboveLimit: 4,
          overLimit: 4,
          clipped: 0,
          excluded: 0,
          rawMaximum,
          creditedMaximum,
        };
        targets.checkpoint.maximumReturn = { ...mrStats };
        m["maximumReturn"] = { ...mrStats };
        (m["odds"] as { rtp: { numerator: string; denominator: string } }).rtp =
          { numerator: "7", denominator: "4" };

        const pool = parseNdjson(parts[3]!.body);
        for (const row of pool) {
          if (row["rawAward"] === "5000000") {
            row["payout"] = "5000000";
          }
        }
        parts[3]!.body = encodeNdjson(pool);

        const rounds = parseNdjson(parts[4]!.body);
        for (const round of rounds) {
          round["snapshotId"] = newMathHash;
          const roundMr = round["maximumReturn"] as {
            policy: { kind: string };
            rawAward: string;
            creditedAward: string;
          };
          roundMr.policy.kind = "natural-limit";
          if (roundMr.rawAward === "5000000") {
            round["total"] = "5000000";
            roundMr.creditedAward = "5000000";
            const evs = round["events"] as Array<{
              delta: string;
              runningTotal: string;
              payload: { kind: string };
            }>;
            for (const ev of evs) {
              if (ev.payload.kind === "award-applied") {
                ev.delta = "5000000";
                ev.runningTotal = "5000000";
              } else if (ev.payload.kind === "round-completed") {
                ev.runningTotal = "5000000";
              }
            }
          }
        }
        parts[4]!.body = encodeNdjson(rounds);

        const mathReportPart = parts.find(
          (p) => p.path === "math-report.json",
        )!;
        const mathReport = JSON.parse(
          decodeUtf8Strict(mathReportPart.body),
        ) as {
          odds: { rtp: { numerator: string; denominator: string } };
          payoutWeights: Array<
            [string, { numerator: string; denominator: string }]
          >;
        };
        mathReport.odds.rtp = { numerator: "7", denominator: "4" };
        mathReport.payoutWeights[2]![0] = "5000000";
        mathReportPart.body = encodeCanonicalJsonLine(mathReport);

        parts[2]!.body = encodeCanonicalJsonLine(targets as JsonObject);
        rebuildIdentities(m, parts);
      });

    // Control: valid natural-limit archive with matching rawMaximum and creditedMaximum passes.
    const validNatural = verifyArchive(buildNaturalLimit("5000000", "5000000"));
    expect(
      validNatural.ok,
      validNatural.ok ? "" : validNatural.error.message,
    ).toBe(true);

    // Forged: natural-limit archive claiming rawMaximum > creditedMaximum with clipped = 0, excluded = 0.
    const forgedNatural = verifyArchive(
      buildNaturalLimit("6000000", "5000000"),
    );
    expect(forgedNatural.ok).toBe(false);
    if (!forgedNatural.ok) {
      expect(forgedNatural.error.stage).toBe("distributionMath");
      expect(forgedNatural.error.message).toMatch(
        /maximumReturn statistics for natural-limit/,
      );
    }
  });

  it("Finding 5: validates event payload fields (heldCells, lockedValues, grid-transformed, win-rules-evaluated) and exact variable-set previous values", () => {
    const v7 = loadRunFixture("run-v7-free-spins.tar");
    const v8 = loadRunFixture("run-v8-composed-per-bucket.tar");

    const mutateEventsAndReplay = (
      fixture: Uint8Array,
      mutateRounds: (rounds: Record<string, unknown>[]) => void,
    ) =>
      repackWithRecomputedDigests(fixture, (m, parts) => {
        const rounds = parseNdjson(parts[4]!.body);
        mutateRounds(rounds);
        parts[4]!.body = encodeNdjson(rounds);
        rebuildIdentities(m, parts);
      });

    // 5a. Empty heldCells array on reveal event
    const isReveal = (kind: unknown) =>
      kind === "grid-revealed" || kind === "cells-revealed";

    const emptyHeld = mutateEventsAndReplay(v8, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find((e) => isReveal(e.payload["kind"]));
        if (ev !== undefined) {
          ev.payload["heldCells"] = [];
          return;
        }
      }
      throw new Error("expected a reveal event in v8 fixture");
    });
    const rEmptyHeld = verifyArchive(emptyHeld);
    expect(rEmptyHeld.ok).toBe(false);
    if (!rEmptyHeld.ok) {
      expect(rEmptyHeld.error.stage).toBe("eventLedger");
      expect(rEmptyHeld.error.message).toMatch(/must be nonempty/);
    }

    // 5b. Out-of-bounds heldCells position on reveal event
    const oobHeld = mutateEventsAndReplay(v8, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find((e) => isReveal(e.payload["kind"]));
        if (ev !== undefined) {
          ev.payload["heldCells"] = [{ position: [99, 0], scope: "spin" }];
          return;
        }
      }
      throw new Error("expected a reveal event in v8 fixture");
    });
    const rOobHeld = verifyArchive(oobHeld);
    expect(rOobHeld.ok).toBe(false);
    if (!rOobHeld.ok) {
      expect(rOobHeld.error.stage).toBe("eventLedger");
      expect(rOobHeld.error.message).toMatch(/out of bounds/);
    }

    // 5c. Out-of-bounds lockedValues on reveal event
    const oobLocked = mutateEventsAndReplay(v8, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find((e) => isReveal(e.payload["kind"]));
        if (ev !== undefined) {
          ev.payload["lockedValues"] = [[[0, 99], "1000000"]];
          return;
        }
      }
      throw new Error("expected a reveal event in v8 fixture");
    });
    const rOobLocked = verifyArchive(oobLocked);
    expect(rOobLocked.ok).toBe(false);
    if (!rOobLocked.ok) {
      expect(rOobLocked.error.stage).toBe("eventLedger");
      expect(rOobLocked.error.message).toMatch(/out of bounds/);
    }

    // 5d. Invalid disposition and invalid ways in win-rules-evaluated
    const badDisposition = mutateEventsAndReplay(v7, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find(
          (e) =>
            e.payload["kind"] === "win-rules-evaluated" &&
            (e.payload["candidates"] as unknown[]).length > 0,
        );
        if (ev !== undefined) {
          (ev.payload["candidates"] as Array<Record<string, unknown>>)[0]![
            "disposition"
          ] = "bogus-disposition";
          return;
        }
      }
      throw new Error("expected a win-rules-evaluated candidate in v7 fixture");
    });
    const rBadDisp = verifyArchive(badDisposition);
    expect(rBadDisp.ok).toBe(false);
    if (!rBadDisp.ok) {
      expect(rBadDisp.error.stage).toBe("eventLedger");
      expect(rBadDisp.error.message).toMatch(/invalid candidate disposition/);
    }

    const badWays = mutateEventsAndReplay(v7, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find(
          (e) =>
            e.payload["kind"] === "win-rules-evaluated" &&
            (e.payload["candidates"] as unknown[]).length > 0,
        );
        if (ev !== undefined) {
          (ev.payload["candidates"] as Array<Record<string, unknown>>)[0]![
            "ways"
          ] = 0;
          return;
        }
      }
      throw new Error("expected a win-rules-evaluated candidate in v7 fixture");
    });
    const rBadWays = verifyArchive(badWays);
    expect(rBadWays.ok).toBe(false);
    if (!rBadWays.ok) {
      expect(rBadWays.error.stage).toBe("eventLedger");
      expect(rBadWays.error.message).toMatch(/ways must be positive/);
    }

    // 5e. Exact variable-set previous value mismatch (same type, wrong value)
    const badPrevVar = mutateEventsAndReplay(v7, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find(
          (e) =>
            e.payload["kind"] === "variable-set" &&
            e.payload["previous"] !== null,
        );
        if (ev !== undefined) {
          const prev = ev.payload["previous"] as {
            type: string;
            value: unknown;
          };
          if (prev.type === "counter") {
            prev.value = (prev.value as number) + 77;
          } else if (prev.type === "flag") {
            prev.value = !(prev.value as boolean);
          } else if (prev.type === "amount") {
            prev.value = (BigInt(prev.value as string) + 1n).toString();
          } else {
            prev.value = `${String(prev.value)}-tampered`;
          }
          return;
        }
      }
      throw new Error(
        "expected a variable-set with non-null previous in v7 fixture",
      );
    });
    const rBadPrev = verifyArchive(badPrevVar);
    expect(rBadPrev.ok).toBe(false);
    if (!rBadPrev.ok) {
      expect(rBadPrev.error.stage).toBe("eventLedger");
      expect(rBadPrev.error.message).toMatch(
        /variable-set previous disagrees with scope state/,
      );
    }

    // 5f. Invalid drawSequences in grid-transformed (future/non-drawn sequence index)
    const badDrawSeq = mutateEventsAndReplay(v8, (rounds) => {
      for (const r of rounds) {
        const ev = (
          r["events"] as Array<{ payload: Record<string, unknown> }>
        ).find((e) => e.payload["kind"] === "grid-transformed");
        if (ev !== undefined) {
          ev.payload["drawSequences"] = [9999];
          return;
        }
      }
      throw new Error("expected a grid-transformed event in v8 fixture");
    });
    const rBadDrawSeq = verifyArchive(badDrawSeq);
    expect(rBadDrawSeq.ok).toBe(false);
    if (!rBadDrawSeq.ok) {
      expect(rBadDrawSeq.error.stage).toBe("eventLedger");
      expect(rBadDrawSeq.error.message).toMatch(/invalid draw sequence/);
    }
  });

  it("Finding 6: rejects impossible diversity minima (grids/patterns/experiences > actual) even on development archives", () => {
    const v2 = loadRunFixture("run-v2-core.tar");

    // 6a. Valid development archive with distinctSeeds > actual (but grids/patterns/experiences <= actual) passes
    const validDev = repackWithRecomputedDigests(v2, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        allocation: {
          exacts: Array<{
            payout: string;
            minima: {
              distinctSeeds: number;
              grids: number;
              patterns: number;
              experiences: number;
            };
          }>;
        };
      };
      const rows = parseNdjson(parts[3]!.body);
      const firstExact = targets.allocation.exacts[0]!;
      const actual = rows.filter(
        (r) => r["payout"] === firstExact.payout,
      ).length;
      firstExact.minima.distinctSeeds = actual + 5;
      m["kind"] = "development";
      m["seedShortfalls"] = [
        {
          scope: "exact",
          lower: firstExact.payout,
          upper: firstExact.payout,
          required: String(actual + 5),
          actual: String(actual),
        },
      ];
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rValidDev = verifyArchive(validDev);
    expect(rValidDev.ok, rValidDev.ok ? "" : rValidDev.error.message).toBe(
      true,
    );

    // 6b. Development archive where minima.grids > actual must be rejected
    const impossibleGrids = repackWithRecomputedDigests(v2, (m, parts) => {
      const targets = JSON.parse(
        new TextDecoder("utf-8").decode(parts[2]!.body),
      ) as {
        allocation: {
          exacts: Array<{
            payout: string;
            minima: {
              distinctSeeds: number;
              grids: number;
              patterns: number;
              experiences: number;
            };
          }>;
        };
      };
      const rows = parseNdjson(parts[3]!.body);
      const firstExact = targets.allocation.exacts[0]!;
      const actual = rows.filter(
        (r) => r["payout"] === firstExact.payout,
      ).length;
      firstExact.minima.distinctSeeds = actual + 5;
      firstExact.minima.grids = actual + 1;
      m["kind"] = "development";
      m["seedShortfalls"] = [
        {
          scope: "exact",
          lower: firstExact.payout,
          upper: firstExact.payout,
          required: String(actual + 5),
          actual: String(actual),
        },
      ];
      parts[2]!.body = encodeCanonicalJsonLine(targets);
      rebuildIdentities(m, parts);
    });
    const rImpossibleGrids = verifyArchive(impossibleGrids);
    expect(rImpossibleGrids.ok).toBe(false);
    if (!rImpossibleGrids.ok) {
      expect(rImpossibleGrids.error.stage).toBe("distributionMath");
      expect(rImpossibleGrids.error.message).toMatch(
        /mandatory outcome diversity shortfall/,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// v9 visual-kit archives
// ---------------------------------------------------------------------------

interface DraftAsset {
  readonly mimeType: "image/png" | "image/webp" | "image/svg+xml";
  readonly body: Uint8Array;
}

const KIT_FILE_RE = /^(?:visual-kit\.json|assets\/.*)$/;

function assetPath({ mimeType, body }: DraftAsset): string {
  const extension = { "image/png": "png", "image/webp": "webp" };
  const suffix = mimeType === "image/svg+xml" ? "svg" : extension[mimeType];
  return `assets/${sha256Hex(body)}.${suffix}`;
}

function assetReference(
  asset: DraftAsset,
  width: number,
  height: number,
): JsonObject {
  return {
    assetId: sha256Hex(asset.body),
    path: assetPath(asset),
    mimeType: asset.mimeType,
    width,
    height,
  };
}

/** Repack `parts` as an archive whose manifest lists exactly those files. */
function packListed(parts: readonly TarPart[], version: number): Uint8Array {
  const manifest = {
    ...parseCanonicalJsonObject(parts[0]!.body),
    version,
    files: parts.slice(1).map(({ path, body }) => ({
      path,
      bytes: String(body.length),
      sha256: sha256Hex(body),
    })),
  };
  return packTar([
    { path: "manifest.json", body: encodeCanonicalJsonLine(manifest) },
    ...parts.slice(1),
  ]);
}

/** Replace any kit in `archive` with a self-consistent one. */
function withKit(
  archive: Uint8Array,
  kit: JsonObject,
  assets: readonly DraftAsset[],
): Uint8Array {
  const assetParts = assets
    .map((asset) => ({ path: assetPath(asset), body: asset.body }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  return packListed(
    [
      ...unpackTar(archive).filter(({ path }) => !KIT_FILE_RE.test(path)),
      { path: "visual-kit.json", body: encodeCanonicalJsonLine(kit) },
      ...assetParts,
    ],
    9,
  );
}

function verifyFailure(archive: Uint8Array) {
  const result = verifyArchive(archive);
  if (result.ok) {
    throw new Error("expected the archive to be rejected");
  }
  return result;
}

describe("v9 visual-kit archives", () => {
  const v9 = loadRunFixture("run-v9-visual-kit.tar");
  const parts = unpackTar(v9);
  const kit = parseCanonicalJsonObject(
    parts.find(({ path }) => path === "visual-kit.json")!.body,
  );
  const themeOnly: JsonObject = {
    version: 1,
    themeKit: kit["themeKit"]!,
    symbols: [],
  };
  const svgAsset = (text: string): DraftAsset => ({
    mimeType: "image/svg+xml",
    body: encodeUtf8(text),
  });
  const canonicalSvg = (body: string) =>
    `<svg height="8" viewBox="0 0 8 8" width="8" xmlns="http://www.w3.org/2000/svg">${body}</svg>`;
  const fixtureAsset = (
    extension: string,
    mimeType: DraftAsset["mimeType"],
  ): DraftAsset => ({
    mimeType,
    body: parts.find(({ path }) => path.endsWith(extension))!.body,
  });
  const gem = svgAsset(canonicalSvg('<rect height="8" width="8"/>'));

  it("restores the kit, its artwork, and a feature-only symbol", () => {
    const result = verifyArchive(v9);
    if (!result.ok || result.archive.kind !== "run-package") {
      throw new Error("expected a verified run package");
    }
    const { archive, report } = result;
    expect(archive.version).toBe(9);
    expect(archive.supplements).toEqual({
      mathReport: true,
      replayEvidence: true,
      visualKit: true,
    });
    expect(report.checks.supplements.status).toBe("pass");
    expect(report.checks["visual-kit"]?.status).toBe("pass");
    expect(archive.math.symbols).toContain("_GEM.1");

    const { manifest, assets } = archive.visualKit!;
    expect(manifest.themeKit.presetId).toBe("emerald-velvet");
    expect(manifest.symbols.map(({ id, name }) => [id, name])).toEqual([
      ["A", "Ace"],
      ["COIN", "Coin"],
      ["_GEM.1", "Gem"],
    ]);
    const [ace, coin, gemSymbol] = manifest.symbols.map(({ artwork }) =>
      assets.get(artwork!.assetId)!,
    );
    expect(ace).toMatchObject({ mimeType: "image/webp", width: 16 });
    expect(coin).toMatchObject({ mimeType: "image/png", height: 16 });
    expect(gemSymbol).toMatchObject({ mimeType: "image/svg+xml", width: 24 });
    expect(assets.get(manifest.logo!.assetId)).toMatchObject({
      width: 96,
      height: 32,
    });
    expect(assets.size).toBe(4);
    for (const [assetId, asset] of assets) {
      expect(sha256Hex(asset.bytes)).toBe(assetId);
    }
  });

  it("omits the kit and its check from earlier versions", () => {
    const result = verifyArchive(
      loadRunFixture("run-v8-composed-per-bucket.tar"),
    );
    expect(result.ok).toBe(true);
    expect(result.report.checks).not.toHaveProperty("visual-kit");
    expect(result.ok && result.archive).not.toHaveProperty("visualKit");
  });

  // A kit moves any game to version 9 without touching its math identity.
  it.each([
    "run-v2-core",
    "run-v3-supplemented",
    "run-v6-fitted",
    "run-v7-free-spins",
    "run-v8-composed-per-bucket",
    "run-v8-alternate-wager",
  ])("verifies a kit on %s", (name) => {
    const original = loadRunFixture(`${name}.tar`);
    const before = verifyArchive(original);
    if (!before.ok || before.archive.kind !== "run-package") {
      throw new Error("expected a verified run package");
    }
    const symbol = {
      id: before.archive.math.symbols[0]!,
      name: "First",
      artwork: assetReference(gem, 8, 8),
    };
    const after = verifyArchive(
      withKit(
        original,
        {
          ...themeOnly,
          symbols: [symbol],
          // Two references may share one asset.
          logo: assetReference(gem, 8, 8),
        },
        [gem],
      ),
    );
    if (!after.ok || after.archive.kind !== "run-package") {
      throw new Error(after.ok ? "wrong archive kind" : after.error.message);
    }
    expect(after.archive.version).toBe(9);
    expect(after.archive.visualKit?.assets.size).toBe(1);
    for (const field of [
      "mathHash",
      "planHash",
      "runHash",
      "distributionHash",
      "checkpointSha256",
      "wager",
      "wagerMode",
      "requiredEventCapabilities",
      "odds",
    ] as const) {
      expect(after.archive[field]).toEqual(before.archive[field]);
    }
    if (name === "run-v8-alternate-wager") {
      expect(after.archive.wagerMode).toBeDefined();
      expect(after.archive.requiredEventCapabilities).toContain(
        "alternate-wager",
      );
    }
  });

  it("verifies a kit without artwork", () => {
    const result = verifyArchive(withKit(v9, themeOnly, []));
    expect(result.ok).toBe(true);
  });

  it("rejects a kit whose version or files disagree with the manifest", () => {
    const withoutKit = parts.filter(({ path }) => !KIT_FILE_RE.test(path));
    const kitParts = parts.filter(({ path }) => KIT_FILE_RE.test(path));
    const replay = parts.findIndex(
      ({ path }) => path === "replay-evidence.json",
    );
    const reordered = [...parts];
    [reordered[replay], reordered[replay + 1]] = [
      reordered[replay + 1]!,
      reordered[replay]!,
    ];
    for (const [archive, message] of [
      [packListed(parts, 8), /requires version 9/],
      [packListed(withoutKit, 9), /requires version 9/],
      [packListed([...withoutKit, ...kitParts.slice(1)], 9), /optional file/],
      [packListed(reordered, 9), /digest/],
      [
        packListed([...parts, { path: "notes.txt", body: gem.body }], 9),
        /digest/,
      ],
      [
        packListed([...parts.slice(0, -2), ...parts.slice(-2).reverse()], 9),
        /sorted/,
      ],
    ] as const) {
      const { error } = verifyFailure(archive);
      expect(error.stage).toBe("canonicalJson");
      expect(error.message).toMatch(message);
    }
  });

  it("rejects asset bytes that disagree with their digest or filename", () => {
    const tampered = parts.map((part) => ({ ...part }));
    const last = tampered[tampered.length - 1]!;
    last.body = new Uint8Array(last.body);
    last.body[0]! ^= 1;
    expect(verifyFailure(packTar(tampered)).error.stage).toBe("digests");

    // Listing the new digest leaves the content-addressed filename stale.
    const { error } = verifyFailure(packListed(tampered, 9));
    expect(error).toEqual({
      stage: "canonicalJson",
      message: "visual-kit asset path disagrees with its digest",
    });
  });

  it("rejects kits that disagree with their assets or the game", () => {
    const logo = assetReference(gem, 8, 8);
    const other = svgAsset(canonicalSvg("<g/>"));
    for (const [archive, message] of [
      [withKit(v9, themeOnly, [gem]), /not referenced/],
      [withKit(v9, { ...themeOnly, logo }, [gem, other]), /not referenced/],
      [withKit(v9, { ...themeOnly, logo }, []), /missing/],
      [
        withKit(v9, { ...themeOnly, logo: assetReference(gem, 8, 9) }, [gem]),
        /dimensions/,
      ],
      [
        withKit(
          v9,
          {
            ...themeOnly,
            logo,
            symbols: [
              { id: "A", name: "Ace", artwork: assetReference(gem, 9, 8) },
            ],
          },
          [gem],
        ),
        /dimensions/,
      ],
      [
        withKit(v9, { ...themeOnly, symbols: [{ id: "ZZ", name: "Z" }] }, []),
        /ZZ is absent from every mode/,
      ],
      [withKit(v9, { ...themeOnly, logo: null }, []), /logo/],
    ] as const) {
      const { error, report } = verifyFailure(archive);
      expect(error.stage).toBe("supplements");
      expect(error.message).toMatch(message);
      expect(report.checks.supplements.status).toBe("fail");
      expect(report.checks["visual-kit"]).toEqual({
        status: "fail",
        message: error.message,
      });
      expect(report.checks.distributionMath.status).toBe("pass");
      expect(report.checks.eventLedger.status).toBe("skipped");
    }
  });

  it("rejects unsafe or noncanonical artwork that is correctly addressed", () => {
    const png = fixtureAsset(".png", "image/png");
    const webp = fixtureAsset(".webp", "image/webp");
    const safe = canonicalSvg("<g/>");
    const artwork: readonly DraftAsset[] = [
      svgAsset(`\ufeff${safe}`),
      svgAsset(canonicalSvg("<!-- note -->")),
      svgAsset(canonicalSvg("<script>alert(1)</script>")),
      svgAsset(safe.replace("<svg ", '<svg onload="alert(1)" ')),
      svgAsset(canonicalSvg('<clipPath clip-path="url(#a)" id="a"/>')),
      svgAsset(safe.replace(' width="8"', ' width="8.0"')),
      { ...png, body: Uint8Array.from([...png.body, 0x3c]) },
      { ...png, mimeType: "image/webp" },
      { ...webp, mimeType: "image/png" },
      { ...webp, body: webp.body.subarray(0, -1) },
    ];
    for (const asset of artwork) {
      const { error } = verifyFailure(
        withKit(v9, { ...themeOnly, logo: assetReference(asset, 8, 8) }, [
          asset,
        ]),
      );
      expect(error.stage).toBe("supplements");
      expect(error.message).toMatch(/^invalid (?:SVG|PNG|WebP) /);
    }
    // The same wrapper accepts valid artwork, so each rejection has one cause.
    const control = withKit(
      v9,
      { ...themeOnly, logo: assetReference(svgAsset(safe), 8, 8) },
      [svgAsset(safe)],
    );
    expect(verifyArchive(control).ok).toBe(true);
  });

  it("rejects a noncanonical visual-kit.json", () => {
    const spaced = parts.map((part) =>
      part.path === "visual-kit.json"
        ? { ...part, body: encodeUtf8(`${JSON.stringify(kit, null, 1)}\n`) }
        : part,
    );
    const { error } = verifyFailure(packListed(spaced, 9));
    expect(error.stage).toBe("supplements");
    expect(error.message).toMatch(/noncanonical/);
  });
});

describe("symbols across game modes", () => {
  it("includes symbols that only the Free Spins feature draws", () => {
    const definition = unpackTar(loadRunFixture("run-v7-free-spins.tar")).find(
      ({ path }) => path === "definition.json",
    )!;
    const math = JSON.parse(decodeUtf8Strict(definition.body)) as unknown[];
    const base = (math[2] as unknown[])[2] as unknown[];
    const feature = math[3] as unknown[];
    const baseSymbols = base[6] as string[];
    feature[6] = [...(feature[6] as string[]), "zz.only"];
    const parsed = parseCanonicalRunMath(
      encodeUtf8(`${JSON.stringify(math)}\n`),
    );
    expect(baseSymbols).not.toContain("zz.only");
    expect(parsed.symbols).toEqual(
      [...new Set([...baseSymbols, ...(feature[6] as string[])])].sort(),
    );
  });
});

describe("byte order marks", () => {
  it("rejects a leading BOM in a canonical JSON entry", () => {
    const bom = Uint8Array.of(0xef, 0xbb, 0xbf);
    const prefixed = (body: Uint8Array) => Uint8Array.from([...bom, ...body]);
    const parts = unpackTar(loadRunFixture("run-v2-core.tar"));
    expect(() => parseCanonicalJsonObject(prefixed(parts[0]!.body))).toThrow();
    const targets = parts.findIndex(({ path }) => path === "targets.json");
    parts[targets]!.body = prefixed(parts[targets]!.body);
    expect(verifyFailure(packListed(parts, 2)).error.stage).toBe(
      "canonicalJson",
    );
  });
});

describe("in-bucket conditional weights and seed-stream binding", () => {
  it("rejects tampered uniform and fitted per-row weights even when bucket sum is preserved", () => {
    const shiftWeightBetweenTwoRows = (
      rows: Record<string, unknown>[],
      idxA: number,
      idxB: number,
    ) => {
      const wA = rows[idxA]!["weight"] as {
        numerator: string;
        denominator: string;
      };
      const wB = rows[idxB]!["weight"] as {
        numerator: string;
        denominator: string;
      };
      const aNum = BigInt(wA.numerator);
      const aDen = BigInt(wA.denominator);
      const bNum = BigInt(wB.numerator);
      const bDen = BigInt(wB.denominator);
      const commonDen = aDen * bDen * 2n;
      const aScaled = aNum * bDen * 2n;
      const bScaled = bNum * aDen * 2n;
      const nextA = makeShare(aScaled + 1n, commonDen);
      const nextB = makeShare(bScaled - 1n, commonDen);
      rows[idxA]!["weight"] = {
        numerator: nextA.numerator.toString(),
        denominator: nextA.denominator.toString(),
      };
      rows[idxB]!["weight"] = {
        numerator: nextB.numerator.toString(),
        denominator: nextB.denominator.toString(),
      };
    };

    // 1. Uniform bucket (v2): shift mass between two rows in the same payout bucket.
    const v2 = loadRunFixture("run-v2-core.tar");
    const tamperedUniform = repackWithRecomputedDigests(v2, (_m, parts) => {
      const rows = parseNdjson(parts[3]!.body);
      const byPayout = new Map<string, number[]>();
      rows.forEach((row, idx) => {
        const key = String(row["payout"]);
        const list = byPayout.get(key) ?? [];
        list.push(idx);
        byPayout.set(key, list);
      });
      const pair = [...byPayout.values()].find((list) => list.length >= 2);
      if (pair === undefined) {
        throw new Error("expected a uniform bucket with at least 2 rows");
      }
      shiftWeightBetweenTwoRows(rows, pair[0]!, pair[1]!);
      parts[3]!.body = encodeNdjson(rows);
    });
    const uniformFailure = verifyFailure(tamperedUniform);
    expect(uniformFailure.error.stage).toBe("distributionMath");
    expect(uniformFailure.error.message).toMatch(
      /pool row differs from frozen allocation and seed/,
    );

    // 2. Fitted bucket (v6): shift mass between two fitted rows in the same payout bucket.
    const v6 = loadRunFixture("run-v6-fitted.tar");
    const tamperedFitted = repackWithRecomputedDigests(v6, (_m, parts) => {
      const targets = JSON.parse(decodeUtf8Strict(parts[2]!.body)) as Record<
        string,
        unknown
      >;
      const fits = targets["diversityFits"] as Record<
        string,
        { units: Record<string, number> }
      >;
      const fitEntry = Object.entries(fits).find(
        ([, entry]) => Object.keys(entry.units).length >= 2,
      );
      if (fitEntry === undefined) {
        throw new Error("expected a diversity fit bucket with at least 2 rows");
      }
      const [fitPayout, fitData] = fitEntry;
      const ordinals = Object.keys(fitData.units).map((k) => Number(k));
      const rows = parseNdjson(parts[3]!.body);
      const idxA = rows.findIndex(
        (r) =>
          String(r["payout"]) === fitPayout && r["ordinal"] === ordinals[0],
      );
      const idxB = rows.findIndex(
        (r) =>
          String(r["payout"]) === fitPayout && r["ordinal"] === ordinals[1],
      );
      expect(idxA).toBeGreaterThanOrEqual(0);
      expect(idxB).toBeGreaterThanOrEqual(0);
      shiftWeightBetweenTwoRows(rows, idxA, idxB);
      parts[3]!.body = encodeNdjson(rows);
    });
    const fittedFailure = verifyFailure(tamperedFitted);
    expect(fittedFailure.error.stage).toBe("distributionMath");
    expect(fittedFailure.error.message).toMatch(
      /pool row differs from diversity fit weights/,
    );
  });

  it("rejects a substituted seed detached from settings.seedPrefix and ordinal", () => {
    const v2 = loadRunFixture("run-v2-core.tar");
    // Flip both a prefix byte (0) and an ordinal-tail byte (31) independently so a
    // verifier that only checks the 24-byte prefix cannot pass.
    for (const byteIndex of [0, 31]) {
      const tamperedSeed = repackWithRecomputedDigests(v2, (_m, parts) => {
        const rows = parseNdjson(parts[3]!.body);
        const rounds = parseNdjson(parts[4]!.body);
        const seed = (rows[0]!["seed"] as number[]).slice();
        seed[byteIndex] = (seed[byteIndex]! ^ 0x01) & 0xff;
        rows[0]!["seed"] = seed;
        rounds[0]!["seed"] = seed;
        parts[3]!.body = encodeNdjson(rows);
        parts[4]!.body = encodeNdjson(rounds);
      });
      const failure = verifyFailure(tamperedSeed);
      expect(failure.error.stage).toBe("distributionMath");
      expect(failure.error.message).toMatch(
        /pool row seed disagrees with seedPrefix and ordinal/,
      );
    }
  });
});

describe("v1 illustrative archive verification guards", () => {
  it("rejects tampered manifest evidence, targets, pool duplicates, fabricated awards, and return mismatches", () => {
    const v1 = loadFixture(V1_FIXTURE);
    // Untampered repack passes, so each rejection below isolates one guard.
    expect(verifyArchive(repackWithRecomputedDigests(v1, () => {})).ok).toBe(
      true,
    );

    // 1. Tampered manifest.evidence.weightedReturn with intact pool and targets.
    const badEvidence = repackWithRecomputedDigests(v1, (manifest) => {
      const evidence = manifest["evidence"] as Record<string, unknown>;
      evidence["weightedReturn"] = (
        BigInt(String(evidence["weightedReturn"])) + 1n
      ).toString();
    });
    const rEvidence = verifyFailure(badEvidence);
    expect(rEvidence.error.stage).toBe("distributionMath");
    expect(rEvidence.error.message).toMatch(
      /manifest evidence disagrees with delivered records/,
    );

    // 2. Tampered targets.json payout weight with intact pool and manifest.evidence.
    const badTargets = repackWithRecomputedDigests(v1, (_m, parts) => {
      const targets = JSON.parse(decodeUtf8Strict(parts[2]!.body)) as Record<
        string,
        unknown
      >;
      const payouts = targets["payouts"] as Array<{
        return: string;
        weight: string;
      }>;
      payouts[0]!.weight = (BigInt(payouts[0]!.weight) + 1n).toString();
      parts[2]!.body = encodeCanonicalJsonLine(targets as JsonObject);
    });
    const rTargets = verifyFailure(badTargets);
    expect(rTargets.error.stage).toBe("distributionMath");
    expect(rTargets.error.message).toMatch(
      /illustrative target payouts disagree with delivered records/,
    );

    // 3. Duplicate seed in pool.ndjson.
    const dupSeed = repackWithRecomputedDigests(v1, (_m, parts) => {
      const rows = parseNdjson(parts[3]!.body);
      expect(rows.length).toBeGreaterThanOrEqual(2);
      rows[1]!["seed"] = rows[0]!["seed"];
      parts[3]!.body = encodeNdjson(rows);
    });
    const rDup = verifyFailure(dupSeed);
    expect(rDup.error.stage).toBe("canonicalJson");
    expect(rDup.error.message).toMatch(/duplicate pool ID or seed/);

    // 4. Fabricated win award amount in wins-evaluated not present in definition.json.
    const fabricatedWin = repackWithRecomputedDigests(v1, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const winRound = rounds.find((r) => {
        const events = r["events"] as Array<{ payload: { kind: string } }>;
        return events.some((e) => e.payload.kind === "award-applied");
      });
      if (winRound === undefined) {
        throw new Error("expected a winning round in v1 fixture");
      }
      const events = winRound["events"] as Array<Record<string, unknown>>;
      const evalEv = events.find(
        (e) =>
          (e["payload"] as Record<string, unknown>)["kind"] ===
          "wins-evaluated",
      )!;
      const wins = (evalEv["payload"] as Record<string, unknown>)[
        "wins"
      ] as Array<Record<string, unknown>>;
      wins[0]!["amount"] = (BigInt(String(wins[0]!["amount"])) + 1n).toString();
      parts[4]!.body = encodeNdjson(rounds);
    });
    const rWin = verifyFailure(fabricatedWin);
    expect(rWin.error.stage).toBe("eventLedger");
    expect(rWin.error.message).toMatch(/invalid win reference/);

    // 5. Pool return disagrees with round event ledger total while distribution math stays consistent.
    const badReturn = repackWithRecomputedDigests(v1, (manifest, parts) => {
      const rows = parseNdjson(parts[3]!.body);
      const weight0 = BigInt(String(rows[0]!["weight"]));
      const oldRet = BigInt(String(rows[0]!["return"]));
      const newRet = oldRet + 1_000_000n;
      rows[0]!["return"] = newRet.toString();

      const payoutWeights = new Map<bigint, bigint>();
      let totalWeight = 0n;
      for (const row of rows) {
        const ret = BigInt(String(row["return"]));
        const w = BigInt(String(row["weight"]));
        totalWeight += w;
        payoutWeights.set(ret, (payoutWeights.get(ret) ?? 0n) + w);
      }
      const sorted = [...payoutWeights.entries()].sort((a, b) =>
        a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0,
      );
      const hitWeight = totalWeight - (payoutWeights.get(0n) ?? 0n);
      let weightedReturn = 0n;
      for (const [p, w] of sorted) {
        weightedReturn += p * w;
      }
      expect(weight0).toBeGreaterThan(0n);

      const evidence = manifest["evidence"] as Record<string, unknown>;
      evidence["totalWeight"] = totalWeight.toString();
      evidence["hitWeight"] = hitWeight.toString();
      evidence["weightedReturn"] = weightedReturn.toString();

      const targets = JSON.parse(decodeUtf8Strict(parts[2]!.body)) as Record<
        string,
        unknown
      >;
      targets["payouts"] = sorted.map(([p, w]) => ({
        return: p.toString(),
        weight: w.toString(),
      }));

      parts[2]!.body = encodeCanonicalJsonLine(targets as JsonObject);
      parts[3]!.body = encodeNdjson(rows);
    });
    const rReturn = verifyFailure(badReturn);
    expect(rReturn.error.stage).toBe("eventLedger");
    expect(rReturn.error.message).toMatch(/round return disagrees with pool/);
  });
});

describe("maximumReturn event-ledger settlement guards", () => {
  it("rejects hard-cap completion and rawAward sum mismatches on policy-governed rounds", () => {
    const v4 = loadRunFixture("run-v4-max-return.tar");
    const syncReplayEvidence = (parts: TarPart[]) => {
      const replayPart = parts.find((p) => p.path === "replay-evidence.json");
      if (replayPart !== undefined) {
        const obj = JSON.parse(decodeUtf8Strict(replayPart.body)) as Record<
          string,
          unknown
        >;
        obj["eventsSha256"] = sha256Hex(parts[4]!.body);
        replayPart.body = encodeCanonicalJsonLine(obj as JsonObject);
      }
    };

    // Untampered repack passes, so each rejection below isolates one ledger guard.
    expect(verifyArchive(repackWithRecomputedDigests(v4, () => {})).ok).toBe(
      true,
    );

    // 1. Policy-governed round ending with reason "hard-cap" must be rejected.
    const hardCapEnd = repackWithRecomputedDigests(v4, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const events = rounds[0]!["events"] as Array<Record<string, unknown>>;
      const completed = events[events.length - 1]!;
      (completed["payload"] as Record<string, unknown>)["reason"] = "hard-cap";
      parts[4]!.body = encodeNdjson(rounds);
      syncReplayEvidence(parts);
    });
    const rHardCap = verifyFailure(hardCapEnd);
    expect(rHardCap.error.stage).toBe("eventLedger");
    expect(rHardCap.error.message).toMatch(
      /policy-governed rounds cannot end with hard-cap/,
    );

    // 2. Round maximumReturn.rawAward disagreeing with sum of award-applied.requested.
    const rawAwardMismatch = repackWithRecomputedDigests(v4, (_m, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const cappedIdx = rounds.findIndex((r) => {
        const mr = r["maximumReturn"] as
          { rawAward: string; creditedAward: string } | undefined;
        return (
          mr !== undefined && BigInt(mr.rawAward) > BigInt(mr.creditedAward)
        );
      });
      expect(cappedIdx).toBeGreaterThanOrEqual(0);
      const round = rounds[cappedIdx]!;
      const events = round["events"] as Array<Record<string, unknown>>;
      // Bump `requested` on the last award-applied event (already clipped by cap, so
      // `delta` and `runningTotal` remain identical while `rawAwardTotal` diverges).
      const lastAward = [...events]
        .reverse()
        .find(
          (ev) =>
            (ev["payload"] as Record<string, unknown>)["kind"] ===
            "award-applied",
        );
      if (lastAward === undefined) {
        throw new Error("expected an award-applied event on capped round");
      }
      const payload = lastAward["payload"] as Record<string, unknown>;
      payload["requested"] = (
        BigInt(String(payload["requested"])) + 1n
      ).toString();
      parts[4]!.body = encodeNdjson(rounds);
      syncReplayEvidence(parts);
    });
    const rRawAward = verifyFailure(rawAwardMismatch);
    expect(rRawAward.error.stage).toBe("eventLedger");
    expect(rRawAward.error.message).toMatch(
      /sum of requested awards disagrees with maximumReturn\.rawAward/,
    );
  });

  it("verifies a real Rust-generated payOnce + untilNoWin package, replays its cascade, and blocks Verified when unclassified attempts are present", () => {
    const payOnceTar = loadRunFixture("run-v8-pay-once-until-no-win.tar");

    // 1. Clean Rust-generated Verified package passes TS verification with exact hashes and cascade replay.
    const clean = verifyArchive(payOnceTar);
    expect(
      clean.ok,
      clean.ok ? "" : `${clean.error.stage}: ${clean.error.message}`,
    ).toBe(true);
    if (!clean.ok || clean.archive.kind !== "run-package") {
      throw new Error("Expected verified run-package");
    }
    expect(clean.archive.packageKind).toBe("verified");
    expect(clean.archive.math.hasUntilNoWin).toBe(true);
    expect(clean.archive.mathHash).toBe(
      "2e36b1cf7e0016dfe66fd1fdc996934f236c0d3359e4fcc720f8d9f708d91400",
    );
    expect(clean.archive.planHash).toBe(
      "a2083ea08c5dd8f2039f598e3b1eee4c1279386cc811068131cc84c71c566e41",
    );
    expect(clean.archive.runHash).toBe(
      "1741709ff57c80cb8668173be7f297ddfdba6a2088f0c586ba3c318540aad160",
    );

    // Replay the 18-unit winning round and confirm 9 cascade removedPositions (surviving [4,0]).
    const winningRound = clean.archive.rounds.find(
      (r) => r["total"] === "18000000",
    );
    expect(winningRound).toBeDefined();
    const frames = projectRoundTimeline(clean.archive, winningRound!);
    const cascadeFrame = frames.find(
      (f) => f.transformation?.operation === "cascade",
    );
    expect(cascadeFrame?.transformation).toBeDefined();
    expect(cascadeFrame?.transformation?.removedPositions).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
      [2, 2],
      [3, 0],
    ]);
    expect(cascadeFrame?.grid?.[4]?.[0]).toBe(
      cascadeFrame?.transformation?.before[4]?.[0],
    );

    // 2. Same real payOnce + untilNoWin package with a known failure, met by the
    // scan or only by the feasibility probe, blocks Verified and allows Development.
    const failureCounts = [
      "unclassifiedAttempts",
      "unscannedProbeFailures",
    ] as const;
    for (const count of failureCounts) {
      const buildWithUnclassified = (kind: "verified" | "development") =>
        repackWithRecomputedDigests(payOnceTar, (manifest, parts) => {
          manifest["kind"] = kind;
          const targets = JSON.parse(decodeUtf8Strict(parts[2]!.body)) as {
            allocation: FrozenAllocation;
            settings: GenerationSettings;
            checkpoint: Checkpoint & {
              unclassifiedAttempts?: number;
              unscannedProbeFailures?: number;
            };
          };
          targets.checkpoint[count] = 1;
          parts[2]!.body = encodeCanonicalJsonLine(
            JSON.parse(JSON.stringify(targets)) as JsonObject,
          );

          const replayPart = parts.find(
            (p) => p.path === "replay-evidence.json",
          );
          if (replayPart !== undefined) {
            const replayObj = JSON.parse(
              decodeUtf8Strict(replayPart.body),
            ) as Record<string, unknown>;
            replayObj["checkpointSha256"] = computeCheckpointSha256({
              ...targets.checkpoint,
              unclassifiedAttempts:
                targets.checkpoint.unclassifiedAttempts ?? 0,
            });
            replayPart.body = encodeCanonicalJsonLine(replayObj as JsonObject);
          }
        });

      const verifiedResult = verifyArchive(buildWithUnclassified("verified"));
      expect(verifiedResult.ok).toBe(false);
      if (!verifiedResult.ok) {
        expect(verifiedResult.error.message).toMatch(/unclassified/);
      }

      const devResult = verifyArchive(buildWithUnclassified("development"));
      expect(
        devResult.ok,
        devResult.ok
          ? ""
          : `${devResult.error.stage}: ${devResult.error.message}`,
      ).toBe(true);
      if (devResult.ok && devResult.archive.kind === "run-package") {
        expect(devResult.archive.math.hasUntilNoWin).toBe(true);
        expect(devResult.archive.packageKind).toBe("development");
      }
    }
  });
});

describe("Cascade multipliers", () => {
  const tar = loadRunFixture("run-v8-cascade-multipliers.tar");

  function winningIndex(rounds: Record<string, unknown>[]): number {
    return rounds.findIndex((round) => round["total"] === "160000000");
  }

  function tamper(
    change: (events: Array<Record<string, unknown>>) => void,
  ): Uint8Array {
    return repackWithRecomputedDigests(tar, (_manifest, parts) => {
      const rounds = parseNdjson(parts[4]!.body);
      const index = winningIndex(rounds);
      expect(index).toBeGreaterThanOrEqual(0);
      const events = rounds[index]!["events"] as Array<Record<string, unknown>>;
      change(events);
      events.forEach((event, sequence) => {
        event["sequence"] = sequence;
      });
      parts[4]!.body = encodeNdjson(rounds);
      const replay = parts.find((part) => part.path === "replay-evidence.json");
      if (replay !== undefined) {
        const evidence = JSON.parse(decodeUtf8Strict(replay.body)) as Record<
          string,
          unknown
        >;
        evidence["eventsSha256"] = sha256Hex(parts[4]!.body);
        replay.body = encodeCanonicalJsonLine(evidence as JsonObject);
      }
    });
  }

  const payloadOf = (event: Record<string, unknown>) =>
    event["payload"] as Record<string, unknown>;
  const counters = (events: Array<Record<string, unknown>>) =>
    events.filter((event) => payloadOf(event)["id"] === "cascade-multiplier");

  it("verifies the exported list, its counter and its 160x round offline", () => {
    const result = verifyArchive(tar);
    expect(
      result.ok,
      result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
    ).toBe(true);
    if (!result.ok || result.archive.kind !== "run-package") {
      throw new Error("expected a verified run package");
    }
    expect(result.archive.math.cascadeMultipliers).toEqual([1, 2, 3, 5]);
    expect(result.archive.math.requiredEventCapabilities).toEqual([
      "scoped-variables",
      "topology-win-rules",
      "grid-transformations",
    ]);
    const round = result.archive.rounds.find(
      (candidate) => candidate["total"] === "160000000",
    );
    const frames = projectRoundTimeline(result.archive, round!);
    const steps = frames
      .filter((frame) => frame.title.startsWith("Cascade multiplier"))
      .map((frame) => frame.title);
    expect(steps).toEqual([
      "Cascade multiplier ×1",
      "Cascade multiplier ×2",
      "Cascade multiplier ×3",
      "Cascade multiplier ×5",
      "Cascade multiplier ×5",
    ]);
    expect(frames.at(-1)?.variables.spin?.get("cascade-multiplier")).toEqual({
      type: "counter",
      value: 5,
    });
  });

  it.each([
    [
      "a different step",
      (events: Array<Record<string, unknown>>) => {
        payloadOf(counters(events)[1]!)["value"] = {
          type: "counter",
          value: 3,
        };
        payloadOf(counters(events)[2]!)["previous"] = {
          type: "counter",
          value: 3,
        };
      },
    ],
    [
      "a missing step",
      (events: Array<Record<string, unknown>>) => {
        events.splice(events.indexOf(counters(events)[4]!), 1);
      },
    ],
    [
      "an extra step",
      (events: Array<Record<string, unknown>>) => {
        const extra = structuredClone(counters(events)[4]!);
        extra["runningTotal"] = events.at(-2)!["runningTotal"];
        events.splice(events.length - 1, 0, extra);
      },
    ],
    [
      "a credit without its factor",
      (events: Array<Record<string, unknown>>) => {
        const awards = events.filter(
          (event) => payloadOf(event)["kind"] === "award-applied",
        );
        // Move the factor between two credits so the total still matches.
        payloadOf(awards[1]!)["requested"] = "10000000";
        awards[1]!["delta"] = "10000000";
        payloadOf(awards[2]!)["requested"] = "40000000";
        awards[2]!["delta"] = "40000000";
        const from = events.indexOf(awards[1]!);
        const to = events.indexOf(awards[2]!);
        for (const event of events.slice(from, to)) {
          event["runningTotal"] = String(
            BigInt(event["runningTotal"] as string) - 10_000_000n,
          );
        }
      },
    ],
  ])("rejects %s", (_name, change) => {
    const failure = verifyFailure(tamper(change));
    expect(failure.error.stage).toBe("eventLedger");
    expect(failure.error.message).toMatch(/cascade multiplier/i);
  });

  it("rejects a package that does not declare scoped variables", () => {
    const failure = verifyFailure(
      repackWithRecomputedDigests(tar, (manifest) => {
        manifest["requiredEventCapabilities"] = [
          "topology-win-rules",
          "grid-transformations",
        ];
      }),
    );
    expect(failure.error.stage).toBe("identities");
  });

  it("verifies a hard cap that keeps the step and cuts its credit", () => {
    const result = verifyArchive(
      loadRunFixture("run-v8-cascade-multipliers-hard-cap.tar"),
    );
    expect(
      result.ok,
      result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
    ).toBe(true);
    if (!result.ok || result.archive.kind !== "run-package") {
      throw new Error("expected a verified run package");
    }
    const round = result.archive.rounds.find(
      (candidate) => candidate["total"] === "45000000",
    );
    const events = round!["events"] as Array<Record<string, unknown>>;
    expect(counters(events)).toHaveLength(3);
    expect(
      events
        .filter((event) => payloadOf(event)["kind"] === "award-applied")
        .map((event) => [payloadOf(event)["requested"], event["delta"]]),
    ).toEqual([
      ["10000000", "10000000"],
      ["20000000", "20000000"],
      ["30000000", "15000000"],
    ]);
    expect(payloadOf(events.at(-1)!)["reason"]).toBe("hard-cap");
  });
});

describe("Marker collect", () => {
  const tar = loadRunFixture("run-v8-marker-collect.tar");
  type Row = Record<string, unknown>;
  const payloadOf = (event: Row) => event["payload"] as Row;
  const collects = (events: Row[]) =>
    events.filter((event) => payloadOf(event)["kind"] === "grid-transformed");

  function tamperRound(
    archive: Uint8Array,
    pick: (round: Row) => boolean,
    change: (events: Row[]) => void,
  ): Uint8Array {
    return repackWithRecomputedDigests(archive, (_manifest, parts) => {
      const events = parts.find((part) => part.path === "events.ndjson")!;
      const rounds = parseNdjson(events.body);
      change(rounds.find(pick)!["events"] as Row[]);
      events.body = encodeNdjson(rounds);
      const replay = parts.find((part) => part.path === "replay-evidence.json");
      if (replay !== undefined) {
        const evidence = JSON.parse(decodeUtf8Strict(replay.body)) as Row;
        evidence["eventsSha256"] = sha256Hex(events.body);
        replay.body = encodeCanonicalJsonLine(evidence as JsonObject);
      }
    });
  }
  const tamper = (change: (events: Row[]) => void) =>
    tamperRound(tar, (round) => round["total"] === "20000000", change);

  it("verifies the scaled collections and their capability offline", () => {
    const result = verifyArchive(tar);
    expect(
      result.ok,
      result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
    ).toBe(true);
    if (!result.ok || result.archive.kind !== "run-package") {
      throw new Error("expected a verified run package");
    }
    expect(result.archive.math.requiredEventCapabilities).toEqual([
      "grid-transformations",
      "scaled-collect",
    ]);
    const round = result.archive.rounds.find(
      (candidate) => candidate["total"] === "20000000",
    );
    const events = round!["events"] as Row[];
    expect(
      collects(events).map((event) => [
        payloadOf(event)["subtotal"],
        payloadOf(event)["markerCount"],
        payloadOf(event)["collected"],
      ]),
    ).toEqual([
      ["2000000", 2, "4000000"],
      ["3000000", 2, "6000000"],
      ["5000000", 2, "10000000"],
    ]);
    const frames = projectRoundTimeline(result.archive, round!);
    expect(frames.map((frame) => frame.title)).toContain(
      "Collect ×2 visible markers",
    );
  });

  it.each([
    [
      "a different marker count",
      (events: Row[]) => {
        const change = payloadOf(collects(events)[0]!);
        change["markerCount"] = 1;
        change["subtotal"] = "4000000";
      },
    ],
    [
      "a subtotal the coin table did not draw",
      (events: Row[]) => {
        payloadOf(collects(events)[0]!)["subtotal"] = "1000000";
      },
    ],
    [
      "a missing marker count",
      (events: Row[]) => {
        delete payloadOf(collects(events)[0]!)["markerCount"];
      },
    ],
    [
      "dropped scaling evidence",
      (events: Row[]) => {
        delete payloadOf(collects(events)[0]!)["markerCount"];
        delete payloadOf(collects(events)[0]!)["subtotal"];
      },
    ],
    [
      "a draw outside the coin table",
      (events: Row[]) => {
        const drawn = events.filter(
          (event) => payloadOf(event)["kind"] === "drawn",
        );
        payloadOf(drawn.at(-1)!)["bound"] = 2;
      },
    ],
  ])("rejects %s", (_name, change) => {
    const failure = verifyFailure(tamper(change));
    expect(failure.error.stage).toBe("eventLedger");
    expect(failure.error.message).toMatch(/marker collect/i);
  });

  it.each([
    [
      "a draw borrowed from an earlier collection",
      (events: Row[]) => {
        payloadOf(collects(events)[1]!)["drawSequences"] = [8];
      },
    ],
    [
      "an extra selection draw",
      (events: Row[]) => {
        payloadOf(collects(events)[1]!)["drawSequences"] = [11, 11];
      },
    ],
    [
      "another collection's position",
      (events: Row[]) => {
        payloadOf(collects(events)[1]!)["positions"] = [[0, 0]];
      },
    ],
    [
      "coins that stay on the grid",
      (events: Row[]) => {
        const change = payloadOf(collects(events)[1]!);
        change["after"] = change["before"];
      },
    ],
    [
      "an unknown action without scaling evidence",
      (events: Row[]) => {
        const change = payloadOf(collects(events)[1]!);
        change["action"] = "coin-z";
        delete change["markerCount"];
        delete change["subtotal"];
      },
    ],
    [
      "another action's label",
      (events: Row[]) => {
        payloadOf(collects(events)[1]!)["action"] = "coin-r";
      },
    ],
  ])("rejects %s", (_name, change) => {
    const failure = verifyFailure(tamper(change));
    expect(failure.error.stage).toBe("eventLedger");
    expect(failure.error.message).toMatch(/marker collect/i);
  });

  it("rejects a marker round that leaves its collections out", () => {
    const failure = verifyFailure(
      tamperRound(
        tar,
        (round) => round["total"] === "0",
        (events) => {
          const reveal = events
            .map(payloadOf)
            .find((payload) => payload["kind"] === "grid-revealed")!;
          (reveal["columns"] as string[][])[3] = ["M"];
        },
      ),
    );
    expect(failure.error.stage).toBe("eventLedger");
    expect(failure.error.message).toMatch(/marker collect.*left out/i);
  });

  it.each([
    ['"limit":0', '"limit":1'],
    ['"id":"coin-p"', '"id":"cascade"'],
    ['"id":"coin-p"', '"id":"coin p"'],
  ])("rejects frozen settings %s written as %s", (from, to) => {
    const { body } = unpackTar(tar).find(
      (file) => file.path === "definition.json",
    )!;
    const text = decodeUtf8Strict(body);
    expect(text).toContain(from);
    expect(() =>
      parseCanonicalRunMath(new TextEncoder().encode(text.replace(from, to))),
    ).toThrow(/marker collect/i);
  });

  const mixed = loadRunFixture("run-v8-marker-collect-mixed.tar");

  it("verifies random picks, earlier changes and unguarded actions on a masked grid", () => {
    const result = verifyArchive(mixed);
    expect(
      result.ok,
      result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
    ).toBe(true);
  });

  const change = (events: Row[], action: string) =>
    collects(events)
      .map(payloadOf)
      .find((payload) => payload["action"] === action)!;

  const reveal = (events: Row[]) =>
    events
      .map(payloadOf)
      .find((payload) => payload["kind"] === "grid-revealed")!;

  it.each([
    [
      "held cells left out",
      (events: Row[]) => {
        delete change(events, "keep")["heldCells"];
      },
    ],
    [
      "another held cell for playback",
      (events: Row[]) => {
        change(events, "keep")["heldCells"] = [
          { position: [0, 1], scope: "spin" },
        ];
      },
    ],
    [
      "a held cell kept for the feature",
      (events: Row[]) => {
        change(events, "keep")["heldCells"] = [
          { position: [0, 0], scope: "feature" },
        ];
      },
    ],
    [
      "held cells before any hold",
      (events: Row[]) => {
        change(events, "clear")["heldCells"] = [
          { position: [0, 0], scope: "spin" },
        ];
      },
    ],
    [
      "held cells on the reveal",
      (events: Row[]) => {
        reveal(events)["heldCells"] = [{ position: [0, 0], scope: "spin" }];
      },
    ],
  ])("rejects %s", (_name, tampering) => {
    const failure = verifyFailure(tamperRound(mixed, () => true, tampering));
    expect(failure.error.stage).toBe("eventLedger");
    expect(failure.error.message).toMatch(/marker collect/i);
  });

  it.each([
    [
      "a mystery symbol its draw did not pick",
      (events: Row[]) => {
        const grid = change(events, "change")["after"] as (string | null)[][];
        grid[1]![0] = "M";
      },
    ],
    [
      "a random cell its draw did not pick",
      (events: Row[]) => {
        change(events, "coin-random")["positions"] = [[0, 1]];
      },
    ],
    [
      "a hold that keeps another cell",
      (events: Row[]) => {
        change(events, "keep")["held"] = [[0, 1]];
      },
    ],
    [
      "a payment on an action that collects nothing",
      (events: Row[]) => {
        change(events, "clear")["collected"] = "1000000";
      },
    ],
    [
      "a grid that does not follow the previous action",
      (events: Row[]) => {
        const grid = change(events, "keep")["before"] as (string | null)[][];
        grid[0]![1] = "M";
      },
    ],
  ])("rejects %s", (_name, tampering) => {
    const failure = verifyFailure(tamperRound(mixed, () => true, tampering));
    expect(failure.error.stage).toBe("eventLedger");
    expect(failure.error.message).toMatch(/marker collect/i);
  });

  it.each([
    ['["2000000",1]', '["1000000000001",1]'],
    ['["2000000",1]', '["2000000",10001]'],
    ['["2000000",1]', '["2000000",1],["2000000",1]'],
    ['"values":[["2000000",1]]', '"values":[]'],
  ])("rejects frozen coin values %s written as %s", (from, to) => {
    const { body } = unpackTar(tar).find(
      (file) => file.path === "definition.json",
    )!;
    const text = decodeUtf8Strict(body);
    expect(text).toContain(from);
    expect(() =>
      parseCanonicalRunMath(new TextEncoder().encode(text.replace(from, to))),
    ).toThrow(/marker collect/i);
  });

  it("rejects a package that does not declare scaled collect", () => {
    const failure = verifyFailure(
      repackWithRecomputedDigests(tar, (manifest) => {
        manifest["requiredEventCapabilities"] = ["grid-transformations"];
      }),
    );
    expect(failure.error.stage).toBe("identities");
  });

  it("verifies a hard cap that cuts a doubled credit", () => {
    const result = verifyArchive(
      loadRunFixture("run-v8-marker-collect-hard-cap.tar"),
    );
    expect(
      result.ok,
      result.ok ? "" : `${result.error.stage}: ${result.error.message}`,
    ).toBe(true);
  });
});
