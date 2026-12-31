import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  PoolSampler,
  PoolSamplerError,
  USTAR_BLOCK_SIZE,
  WAGER_UNITS,
  computePlanHash,
  computePoolStats,
  computeRunHash,
  deriveSeedFromString,
  encodeCanonicalJsonLine,
  encodeUtf8,
  projectRoundTimeline,
  sha256Hex,
  verifyArchive,
  type ArchiveFileEntry,
  type FrozenAllocation,
  type GenerationSettings,
  type JsonObject,
  type VerifiedRunArchive,
} from "@emotiona/consumer";
import { buildCheckFacts, listChecks, summarizeChecks } from "./checks-model";
import { formatRoundCount, MAX_VERIFY_ARCHIVE_BYTES } from "./format";
import { ArchiveFilesPanel } from "./archive-files";
import { OfflinePlaytest } from "./offline-playtest";
import { PoolPanel } from "./pool";
import { RoundReplay } from "./round-replay";
import { BUNDLED_SAMPLES } from "./samples";
import { SectionChrome } from "./section-chrome";
import { VerifierApp } from "./verifier-app";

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
    if (header.every((b) => b === 0)) break;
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

function packTar(parts: readonly TarPart[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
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
    let sum = 0;
    for (let i = 0; i < USTAR_BLOCK_SIZE; i += 1) {
      sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    }
    header.set(encodeUtf8(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    chunks.push(header, part.body);
    const padLen =
      (USTAR_BLOCK_SIZE - (part.body.length % USTAR_BLOCK_SIZE)) %
      USTAR_BLOCK_SIZE;
    if (padLen > 0) chunks.push(new Uint8Array(padLen));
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

function buildValidDevelopmentTar(baseBytes: Uint8Array): Uint8Array {
  const verified = verifyArchive(baseBytes);
  if (!verified.ok || verified.archive.kind !== "run-package") {
    throw new Error("Expected valid v2 sample archive");
  }
  const parts = unpackTar(baseBytes);
  const decoder = new TextDecoder("utf-8");
  const manifest = JSON.parse(decoder.decode(parts[0]!.body)) as Record<
    string,
    unknown
  >;
  const targets = JSON.parse(decoder.decode(parts[2]!.body)) as {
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
    checkpoint: { runHash: string };
  };
  const firstExact = targets.allocation.exacts[0]!;
  const actualCount = verified.archive.pool.filter(
    (row) => row.payout.toString() === firstExact.payout,
  ).length;
  const requiredCount = actualCount + 4;
  firstExact.minima.distinctSeeds = requiredCount;

  const updatedAllocation: FrozenAllocation = {
    ...verified.archive.allocation,
    exacts: verified.archive.allocation.exacts.map((exact, idx) =>
      idx === 0
        ? {
            ...exact,
            minima: {
              ...exact.minima,
              distinctSeeds: requiredCount,
            },
          }
        : exact,
    ),
  };
  const updatedSettings: GenerationSettings = verified.archive.settings;
  const newPlanHash = computePlanHash(updatedAllocation);
  const newRunHash = computeRunHash(newPlanHash, updatedSettings);

  targets.checkpoint.runHash = newRunHash;
  manifest["kind"] = "development";
  manifest["planHash"] = newPlanHash;
  manifest["runHash"] = newRunHash;
  manifest["seedShortfalls"] = [
    {
      scope: "exact",
      lower: firstExact.payout,
      upper: firstExact.payout,
      required: String(requiredCount),
      actual: String(actualCount),
    },
  ];
  parts[2]!.body = encodeCanonicalJsonLine(targets);

  const files = manifest["files"] as Array<Record<string, unknown>>;
  for (let i = 1; i < parts.length; i += 1) {
    const fileEntry = files[i - 1];
    if (fileEntry !== undefined) {
      fileEntry["bytes"] = String(parts[i]!.body.length);
      fileEntry["sha256"] = sha256Hex(parts[i]!.body);
    }
  }
  parts[0]!.body = encodeCanonicalJsonLine(manifest as JsonObject);
  const repacked = packTar(parts);

  // Sanity check that our synthetic development archive genuinely passes verification.
  const check = verifyArchive(repacked);
  if (!check.ok || check.archive.kind !== "run-package") {
    throw new Error(
      `Synthetic development archive failed: ${check.ok ? "wrong kind" : check.error.message}`,
    );
  }
  return repacked;
}

function buildEventLedgerFailureTar(baseBytes: Uint8Array): Uint8Array {
  const parts = unpackTar(baseBytes);
  const decoder = new TextDecoder("utf-8");
  const manifest = JSON.parse(decoder.decode(parts[0]!.body)) as {
    files: Array<{ path: string; bytes: string; sha256: string }>;
  };
  const eventsPart = parts.find((part) => part.path === "events.ndjson")!;
  const lines = decoder.decode(eventsPart.body).trimEnd().split("\n");
  const firstRound = JSON.parse(lines[0]!) as {
    events: Array<{ sequence: number }>;
  };
  // Break sequence numbering so container/digests/canonicalJson/identities/math pass
  // and supplements is skipped ("No optional supplement files..."), while eventLedger fails.
  firstRound.events[0]!.sequence = 99;
  lines[0] = decoder.decode(encodeCanonicalJsonLine(firstRound)).trimEnd();
  eventsPart.body = encodeUtf8(`${lines.join("\n")}\n`);

  const eventsEntry = manifest.files.find(
    (entry) => entry.path === "events.ndjson",
  )!;
  eventsEntry.bytes = String(eventsPart.body.length);
  eventsEntry.sha256 = sha256Hex(eventsPart.body);
  parts[0]!.body = encodeCanonicalJsonLine(manifest);
  const repacked = packTar(parts);
  const check = verifyArchive(repacked);
  if (check.ok || check.error.stage !== "eventLedger") {
    throw new Error(
      `Expected eventLedger failure, got ${check.ok ? "ok" : check.error.stage}`,
    );
  }
  return repacked;
}

function makeTarFile(bytes: Uint8Array, name: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const file = new File([copy], name, { type: "application/x-tar" });
  Object.defineProperty(file, "arrayBuffer", {
    value: () => Promise.resolve(copy.buffer),
  });
  return file;
}

// `refilled` is the symbol drawn into the removed cell at reel 1, row 2. "A"
// repeats the removed symbol, so the cascade records no change there.
function motionArchive(refilled = "COIN"): VerifiedRunArchive {
  // Keep the fixture's pool and payout ledger. Add synthetic zero-delta events to
  // its first (zero-return) round so each grid transition can be asserted by hand.
  const parts = unpackTar(BUNDLED_SAMPLES[1]!.getBytes());
  const manifestPart = parts[0]!;
  const events = parts.find(({ path }) => path === "events.ndjson")!;
  const replay = parts.find(({ path }) => path === "replay-evidence.json")!;
  const math = parts.find(({ path }) => path === "math-report.json")!;
  const decoder = new TextDecoder();
  const lines = decoder.decode(events.body).trimEnd().split("\n");
  const round = JSON.parse(lines[0]!) as { events: JsonObject[] };
  const originalCount = round.events.length;
  const base = [
    ["A", "A"],
    ["A", "COIN"],
    ["COIN", "A"],
    ["A", "A"],
  ];
  const dropped = [
    ["A", refilled],
    ["COIN", "A"],
    ["COIN", "A"],
    ["A", "A"],
  ];
  const recolored = [
    ["A", refilled],
    ["COIN", "A"],
    ["A", "A"],
    ["A", "A"],
  ];
  const expanded = [
    ["A", refilled],
    ["COIN", "A"],
    ["A", "A"],
    ["COIN", "COIN"],
  ];
  const collected = [
    ["A", null],
    ["COIN", "A"],
    ["A", "A"],
    ["COIN", "COIN"],
  ];
  const removed = [
    ["A", null],
    ["COIN", "A"],
    ["A", "A"],
    [null, "COIN"],
  ];
  function transform(
    operation: string,
    before: (string | null)[][],
    after: (string | null)[][],
    positions: number[][],
  ): JsonObject {
    return {
      kind: "grid-transformed",
      action: operation,
      operation,
      before,
      after,
      positions,
      held: [[0, 0]],
      heldCells: [{ position: [0, 0], scope: "feature" }],
      drawSequences: [],
      collected: "0",
    };
  }
  const payloads: JsonObject[] = [
    transform("hold", base, base, []),
    {
      kind: "win-rules-evaluated",
      candidates: [
        {
          id: "held-win",
          ruleId: "test",
          lineId: null,
          symbolId: "A",
          positions: [
            [0, 0],
            [0, 1],
          ],
          base: "0",
          bonuses: [],
          multiplier: "1",
          amount: "0",
          disposition: "accepted",
        },
        {
          id: "coin-win",
          ruleId: "test",
          lineId: null,
          symbolId: "COIN",
          positions: [[1, 1]],
          base: "0",
          bonuses: [],
          multiplier: "1",
          amount: "0",
          disposition: "accepted",
        },
      ],
    },
    transform(
      "cascade",
      base,
      dropped,
      [
        [0, 1],
        [1, 0],
        [1, 1],
      ].filter(([reel, row]) => base[reel!]![row!] !== dropped[reel!]![row!]),
    ),
    transform("mystery", dropped, recolored, [[2, 0]]),
    transform("expand", recolored, expanded, [
      [3, 0],
      [3, 1],
    ]),
    transform("collect", expanded, collected, [[0, 1]]),
    transform("remove", collected, removed, [[3, 0]]),
    transform("refill", removed, expanded, [
      [0, 1],
      [3, 0],
    ]),
    transform("respin", expanded, base, [
      [0, 1],
      [1, 0],
      [1, 1],
      [3, 0],
      [3, 1],
    ]),
  ];
  const complete = round.events.pop()!;
  round.events.splice(
    -1,
    1,
    ...payloads.map((payload) => ({ ...complete, payload })),
  );
  round.events.push(complete);
  round.events = round.events.map((event, sequence) => ({
    ...event,
    sequence,
  }));
  lines[0] = decoder.decode(encodeCanonicalJsonLine(round)).trimEnd();
  events.body = encodeUtf8(lines.join("\n") + "\n");

  const manifest = JSON.parse(decoder.decode(manifestPart.body)) as {
    odds: { eventCount: number };
    files: { path: string; bytes: string; sha256: string }[];
  };
  manifest.odds.eventCount += round.events.length - originalCount;
  replay.body = encodeCanonicalJsonLine({
    ...(JSON.parse(decoder.decode(replay.body)) as JsonObject),
    eventCount: manifest.odds.eventCount,
    eventsSha256: sha256Hex(events.body),
  });
  math.body = encodeCanonicalJsonLine({
    ...(JSON.parse(decoder.decode(math.body)) as JsonObject),
    odds: manifest.odds,
  });
  for (const part of [events, replay, math]) {
    const entry = manifest.files.find(({ path }) => path === part.path)!;
    entry.bytes = String(part.body.length);
    entry.sha256 = sha256Hex(part.body);
  }
  manifestPart.body = encodeCanonicalJsonLine(manifest);
  const verified = verifyArchive(packTar(parts));
  if (!verified.ok || verified.archive.kind !== "run-package") {
    throw new Error(verified.ok ? "Expected a v8 run" : verified.error.message);
  }
  return verified.archive;
}

describe("Offline Archive Verifier (/verify)", () => {
  it.each([
    [1, 422],
    [2, 211],
  ])(
    "shows clipped column drops and commits single-spin metrics after settling at %d×",
    async (speed, duration) => {
      const verified = verifyArchive(BUNDLED_SAMPLES[0]!.getBytes());
      if (!verified.ok) throw new Error("Expected a verified sample archive");
      vi.useFakeTimers();
      try {
        render(
          <OfflinePlaytest
            archive={verified.archive}
            stats={computePoolStats(verified.archive)}
            onInspectRound={vi.fn()}
          />,
        );
        expect(screen.getByRole("button", { name: "1×" })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
        fireEvent.click(screen.getByRole("button", { name: `${speed}×` }));
        fireEvent.click(screen.getByRole("button", { name: "Spin · 1×" }));
        const metrics = within(
          screen.getByLabelText("Playtest session metrics"),
        );
        expect(metrics.getByText("0", { exact: true })).toBeVisible();
        const cabinet = screen.getByLabelText("Playtest cabinet grid");
        expect(
          cabinet.querySelector(
            '.verifier-grid-col > .verifier-grid-track > [data-pos="0,0"].gm-anim-drop',
          ),
        ).toBeVisible();
        await act(() => vi.advanceTimersByTimeAsync(duration - 1));
        expect(metrics.getByText("0", { exact: true })).toBeVisible();
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(metrics.getByText("1", { exact: true })).toBeVisible();
        expect(cabinet.querySelector(".gm-anim-drop")).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchSpy = vi.fn(() => {
      throw new Error("Unexpected network fetch during offline verification");
    });
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("highlights, clears and drops a cascade while keeping the held tile in place", async () => {
    const archive = motionArchive();
    const sampler = new PoolSampler(archive);
    const label = ["motion", "cascade", "verifier", "test"].find(
      (seed) =>
        sampler.sampleBySeed(deriveSeedFromString(seed), 0).poolIndex === 0,
    );
    if (label === undefined)
      throw new Error("Expected a seed drawing fixture round 0");
    vi.useFakeTimers();
    try {
      render(
        <OfflinePlaytest
          archive={archive}
          stats={computePoolStats(archive)}
          onInspectRound={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByLabelText("Deterministic seed"));
      fireEvent.change(screen.getByLabelText("Deterministic seed value"), {
        target: { value: label },
      });
      fireEvent.click(screen.getByRole("button", { name: "Spin · 1×" }));
      const cabinet = screen.getByLabelText("Playtest cabinet grid");
      const cell = (pos: string) =>
        cabinet.querySelector(`[data-pos="${pos}"]`);
      const advance = (duration: number) =>
        act(() => vi.advanceTimersByTimeAsync(duration));
      await advance(386);
      expect(cell("0,0")).toHaveClass("gm-anim-lock", "gm-layer-barrier");
      await advance(520);
      expect(screen.getByText("Chain 1 · 1/3 Highlight")).toBeVisible();
      expect(cell("0,1")).toHaveClass("is-win");
      expect(cell("1,1")).toHaveTextContent("COIN");
      await advance(320);
      expect(cell("0,1")).toHaveClass("gm-anim-clear");
      expect(cell("0,0")).not.toHaveClass("gm-anim-clear");
      await advance(185);
      expect(cell("0,1")).toHaveClass("gm-anim-refill-glint");
      expect(cell("0,1")).toHaveStyle("--gm-drop-start-opacity: 0.25");
      expect(cell("1,1")).toHaveAttribute("data-motion-kind", "fall");
      expect(cell("1,1")).toHaveTextContent("A");
      expect(cell("0,0")).not.toHaveClass("gm-anim-drop");
      await advance(402);
      expect(cell("2,0")).toHaveClass("gm-anim-mystery");
      await advance(520);
      expect(cell("3,0")).toHaveClass("gm-anim-expand");
      await advance(520);
      expect(cell("0,1")).toHaveClass("gm-anim-collect");
      expect(cell("0,1")).toHaveTextContent("COIN");
      await advance(520);
      expect(cell("3,0")).toHaveClass("gm-anim-clear");
      expect(cell("0,1")).toHaveTextContent("—");
      await advance(520);
      expect(cell("3,0")).toHaveClass("gm-anim-refill-glint");
      await advance(520);
      expect(cell("0,1")).toHaveClass("gm-anim-drop");
      expect(cell("0,0")).not.toHaveClass("gm-anim-drop");
      await advance(520);
      expect(screen.getByText("Settled")).toBeVisible();
    } finally {
      vi.useRealTimers();
    }
  });

  it("commits each reserved draw once across Space, button, tab changes and Auto 100", async () => {
    const verified = verifyArchive(BUNDLED_SAMPLES[0]!.getBytes());
    if (!verified.ok) throw new Error("Expected a verified sample archive");
    const { archive } = verified;
    const stats = computePoolStats(archive);
    const view = (visible: boolean) => (
      <OfflinePlaytest
        archive={archive}
        stats={stats}
        visible={visible}
        onInspectRound={vi.fn()}
      />
    );
    vi.useFakeTimers();
    try {
      const { rerender } = render(view(true));
      const spin = () =>
        fireEvent.click(screen.getByRole("button", { name: "Spin · 1×" }));
      const space = () =>
        fireEvent.keyDown(window, { key: " ", code: "Space" });
      const expectCount = (value: number) => {
        expect(
          within(screen.getByLabelText("Playtest session metrics")).getByText(
            String(value),
            { exact: true },
          ),
        ).toBeVisible();
        expect(screen.getByText(`draw #${value}`)).toBeVisible();
      };
      fireEvent.click(screen.getByLabelText("Deterministic seed"));
      const seedInput = screen.getByLabelText("Deterministic seed value");
      expect(fireEvent.keyDown(seedInput, { key: " ", code: "Space" })).toBe(
        true,
      );
      expectCount(0);
      expect(space()).toBe(false);
      expect(screen.getByText("draw #1")).toBeVisible();
      space();
      expectCount(1);
      spin();
      fireEvent.click(screen.getByRole("button", { name: "Snap" }));
      expectCount(2);
      spin();
      rerender(view(false));
      expectCount(3);
      expect(space()).toBe(true);
      rerender(view(true));
      spin();
      fireEvent.click(screen.getByRole("button", { name: "Auto 100 spins" }));
      expectCount(104);
      await act(() => vi.runAllTimersAsync());
      expectCount(104);
      spin();
      fireEvent.click(screen.getByRole("button", { name: "Reset session" }));
      await act(() => vi.runAllTimersAsync());
      expectCount(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("bypasses motion when the operating system requests reduced motion", () => {
    const verified = verifyArchive(BUNDLED_SAMPLES[0]!.getBytes());
    if (!verified.ok) throw new Error("Expected a verified sample archive");
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    render(
      <OfflinePlaytest
        archive={verified.archive}
        stats={computePoolStats(verified.archive)}
        onInspectRound={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Spin · 1×" }));
    expect(
      within(screen.getByLabelText("Playtest session metrics")).getByText("1", {
        exact: true,
      }),
    ).toBeVisible();
    expect(
      screen
        .getByLabelText("Playtest cabinet grid")
        .querySelector(".gm-anim-drop"),
    ).toBeNull();
  });

  it.each([
    ["a different", "COIN", ["0,1", "1,0", "1,1"]],
    ["an identical", "A", ["1,0", "1,1"]],
  ])(
    "marks removed cells before and recorded changes after %s refill",
    (_, refilled, changed) => {
      const archive = motionArchive(refilled);
      const cascade = projectRoundTimeline(archive, 0).findIndex(
        (frame) => frame.transformation?.operation === "cascade",
      );
      render(
        <RoundReplay
          archive={archive}
          selectedPoolIndex={0}
          onSelectPoolIndex={vi.fn()}
        />,
      );
      fireEvent.change(screen.getByLabelText("Event timeline scrubber"), {
        target: { value: String(cascade) },
      });
      const marked = (label: string, name: string) =>
        Array.from(
          screen.getByLabelText(label).querySelectorAll<HTMLElement>(name),
          (cell) => cell.dataset.pos,
        ).sort();
      expect(marked("Grid before transformation", ".is-win")).toEqual([
        "0,1",
        "1,1",
      ]);
      // Reel 2, row 1 only moved under gravity: changed, but never removed.
      expect(marked("Grid after transformation", ".is-changed")).toEqual(
        changed,
      );
    },
  );

  it.each([0.5, 1, 2, 4])(
    "animates only forward replay playback at %d×",
    (speed) => {
      const archive = motionArchive();
      const cascade = projectRoundTimeline(archive, 0).findIndex(
        (frame) => frame.transformation?.operation === "cascade",
      );
      expect(cascade).toBeGreaterThan(0);
      render(
        <RoundReplay
          archive={archive}
          selectedPoolIndex={0}
          onSelectPoolIndex={vi.fn()}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: `${speed}×` }));
      const seek = (index: number) =>
        fireEvent.change(screen.getByLabelText("Event timeline scrubber"), {
          target: { value: String(index) },
        });
      const step = () =>
        fireEvent.click(screen.getByRole("button", { name: "Step Forward" }));
      const after = () => screen.getByLabelText("Grid after transformation");
      seek(cascade - 1);
      step();
      const falling = after().querySelector<HTMLElement>(
        '[data-pos="1,1"].gm-anim-drop',
      )!;
      expect(falling).toBeVisible();
      expect(falling).toHaveTextContent("A");
      const end =
        parseFloat(falling.style.getPropertyValue("--gm-anim-dur")) +
        parseFloat(falling.style.getPropertyValue("--gm-anim-delay"));
      expect(end).toBeLessThanOrEqual(Math.floor((450 / speed) * 0.85));
      const before = screen.getByLabelText("Grid before transformation");
      expect(
        before.querySelector('[data-pos="0,1"].gm-anim-clear'),
      ).toBeVisible();
      expect(
        before.querySelector('[data-pos="0,0"].gm-layer-barrier'),
      ).toBeVisible();
      step();
      fireEvent.click(screen.getByRole("button", { name: "Step Back" }));
      expect(after().querySelector(".gm-anim-drop")).toBeNull();
      seek(cascade - 1);
      seek(cascade);
      expect(after().querySelector(".gm-anim-drop")).toBeNull();
    },
  );

  it("loads both bundled sample archives (v2 and v8) with zero network requests and renders full scorecard", async () => {
    const user = userEvent.setup();
    render(<VerifierApp />);

    expect(
      screen.getByRole("heading", { name: "Verify an Emotiona archive" }),
    ).toBeVisible();
    expect(
      screen.getByText("Runs in this browser · nothing is uploaded"),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: /Classic Lines/i }));

    expect(screen.getByText("Every offline check passed")).toBeVisible();
    expect(document.title).toContain("Verified archive");
    const stages = screen.getByLabelText("Verification stages");
    expect(within(stages).getByText("USTAR Container")).toBeVisible();
    expect(within(stages).getByText("SHA-256 Digests")).toBeVisible();
    expect(within(stages).getByText("Canonical JSON")).toBeVisible();
    expect(within(stages).getByText("Cryptographic Identities")).toBeVisible();
    expect(within(stages).getByText("Exact Rational Math")).toBeVisible();
    expect(within(stages).getByText("Event Ledger")).toBeVisible();
    expect(
      within(stages).getByRole("button", { name: /Optional Supplements/i }),
    ).toHaveAttribute("data-status", "skipped");
    expect(
      stages.querySelector(
        '[data-stage="supplements"] .ui-status[data-status="skipped"]',
      ),
    ).not.toBeNull();
    const identities = within(
      screen.getByLabelText("Cryptographic identities"),
    );
    expect(identities.getByText("Math")).toHaveAttribute("title", "mathHash");
    expect(identities.getByText("Payout plan")).toHaveAttribute(
      "title",
      "planHash",
    );
    expect(identities.getByText("Run hash")).toHaveAttribute(
      "title",
      "runHash",
    );
    expect(
      identities.getByRole("button", { name: "Copy Payout plan" }),
    ).toBeVisible();
    expect(
      within(stages).getByText(
        /^Verified Math, Payout plan, Run hash, .*Checkpoint/u,
      ),
    ).toBeVisible();

    // Inspector Scope tab exposes the offline verification boundary.
    await user.click(screen.getByRole("tab", { name: "Scope" }));
    expect(screen.getByText("Verified offline in this browser")).toBeVisible();

    // Clear and load Composed Features (v8)
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(
      screen.getByRole("button", { name: /Composed Features/i }),
    );

    expect(screen.getByText("Every offline check passed")).toBeVisible();
    await user.click(screen.getByRole("tab", { name: "Pool" }));
    expect(screen.getByText("feature-transitions")).toBeVisible();
    expect(screen.getByText("locked-coins")).toBeVisible();
    expect(screen.getByText("per-bucket")).toBeVisible();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("handles valid, development, tampered, and non-archive uploads, replacing all state and never appearing verified on failure", async () => {
    const v2Bytes = BUNDLED_SAMPLES[0]!.getBytes();
    const devBytes = buildValidDevelopmentTar(v2Bytes);
    const tamperedBytes = new Uint8Array(v2Bytes);
    tamperedBytes[512 + 20] = (tamperedBytes[512 + 20]! ^ 0xff) & 0xff;
    const nonArchiveBytes = encodeUtf8("plain text is not a tar archive");

    const user = userEvent.setup();
    render(<VerifierApp />);
    const input = screen.getByLabelText("Choose an Emotiona .tar archive");

    // 1. Valid archive upload -> switch to Pool tab
    fireEvent.change(input, {
      target: { files: [makeTarFile(v2Bytes, "valid-v2.tar")] },
    });
    expect(await screen.findByText("Every offline check passed")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Playtest" })).toBeEnabled();
    expect(screen.getByRole("tab", { name: "Round replay" })).toBeEnabled();
    await user.click(screen.getByRole("tab", { name: "Pool" }));
    expect(screen.getByRole("tab", { name: "Pool" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // 2. Development archive upload with disclosed seedShortfalls -> resets to Checks
    fireEvent.change(input, {
      target: { files: [makeTarFile(devBytes, "dev-shortfall.tar")] },
    });
    expect(
      await screen.findByText("Development archive — shortfalls disclosed"),
    ).toBeVisible();
    expect(screen.getByRole("tab", { name: "Checks" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(screen.getByRole("tab", { name: "Pool" }));
    expect(
      screen.getByRole("heading", { name: "Seed shortfalls" }),
    ).toBeVisible();
    expect(screen.getByRole("tab", { name: "Playtest" })).toBeEnabled();

    // 3. Tampered archive upload -> replaces everything, explains what failed in other sections, never looks verified
    fireEvent.change(input, {
      target: { files: [makeTarFile(tamperedBytes, "tampered.tar")] },
    });
    expect(await screen.findByText("Verification failed")).toBeVisible();
    // The title changes in an effect, which can run just after the text appears.
    await waitFor(() =>
      expect(document.title).toContain("Verification failed"),
    );
    expect(document.title).not.toMatch(/Verified archive/iu);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Verification failed");
    expect(alert.textContent).not.toMatch(/\bverified\b/iu);
    expect(screen.queryByLabelText("Cryptographic identities")).toBeNull();
    expect(screen.queryByText("Seed shortfalls")).toBeNull();
    for (const [name, heading] of [
      ["Pool", "The pool can't be shown"],
      ["Playtest", "Playtest can't run"],
      ["Round replay", "Rounds can't be replayed"],
      ["Files", "The files can't be shown"],
    ] as const) {
      await user.click(screen.getByRole("tab", { name }));
      expect(screen.getByRole("heading", { name: heading })).toBeVisible();
      await user.click(screen.getByRole("button", { name: "See the checks" }));
    }
    expect(
      document.querySelectorAll('.ui-status[data-status="skipped"]').length,
    ).toBeGreaterThan(0);

    // 4. Non-archive file -> container fails, remaining checks are grey dashes (skipped)
    fireEvent.change(input, {
      target: { files: [makeTarFile(nonArchiveBytes, "notes.txt")] },
    });
    expect(await screen.findByText("notes.txt")).toBeVisible();
    expect(screen.getByText("Verification failed")).toBeVisible();
    expect(
      document.querySelector(
        '[data-stage="container"] .ui-status[data-status="failed"]',
      ),
    ).not.toBeNull();
    expect(
      document.querySelectorAll(
        '[data-stage] .ui-status[data-status="skipped"]',
      ),
    ).toHaveLength(6);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("supports keyboard navigation across the five sections and opens check details in a phone sheet with Escape focus return", async () => {
    const user = userEvent.setup();
    render(<VerifierApp />);

    await user.click(screen.getByRole("button", { name: /Classic Lines/i }));
    const checksTab = screen.getByRole("tab", { name: "Checks" });
    checksTab.focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Pool" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Pool" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Files" })).toHaveFocus();
    await user.keyboard("{Home}");
    expect(checksTab).toHaveFocus();

    // Replay round 1 action in desktop Event Ledger inspector switches to Round replay
    await user.click(screen.getByRole("button", { name: /Replay round 1/i }));
    expect(screen.getByRole("tab", { name: "Round replay" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("opens check details in a phone bottom sheet and restores focus on Escape", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 640px)",
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const user = userEvent.setup();
    render(<VerifierApp />);

    await user.click(screen.getByRole("button", { name: /Classic Lines/i }));
    const digestsButton = screen.getByRole("button", {
      name: /SHA-256 Digests/i,
    });
    await user.click(digestsButton);

    const dialog = screen.getByRole("dialog", { name: "SHA-256 Digests" });
    expect(dialog).toBeVisible();
    await user.click(within(dialog).getByRole("tab", { name: "Scope" }));
    expect(
      within(dialog).getByText("Verified offline in this browser"),
    ).toBeVisible();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(digestsButton).toHaveFocus();
  });

  it("runs deterministic and auto-100 Offline Playtest spins and jumps directly to Round Replay", async () => {
    const user = userEvent.setup();
    render(<VerifierApp />);

    await user.click(
      screen.getByRole("button", { name: /Composed Features/i }),
    );
    await user.click(screen.getByRole("tab", { name: "Playtest" }));

    // Enable deterministic seed and spin 3 times
    await user.click(screen.getByRole("button", { name: "Instant" }));
    const seedToggle = screen.getByLabelText("Deterministic seed");
    await user.click(seedToggle);
    const seedInput = screen.getByLabelText("Deterministic seed value");
    await user.clear(seedInput);
    await user.type(seedInput, "determinism-check");

    const spinButton = screen.getByRole("button", { name: "Spin · 1×" });
    await user.click(spinButton);
    await user.click(spinButton);
    await user.click(spinButton);

    const firstOutcome = screen.getByText(/Round #.*Mode/u).textContent;
    const metricsRegion = screen.getByLabelText("Playtest session metrics");
    const firstBankroll =
      within(metricsRegion).getAllByText(/×$/u)[0]?.textContent;

    // Reset and replay the exact same 3 spins under the same deterministic seed
    await user.click(screen.getByRole("button", { name: "Reset session" }));
    await user.click(spinButton);
    await user.click(spinButton);
    await user.click(spinButton);

    expect(screen.getByText(/Round #.*Mode/u).textContent).toBe(firstOutcome);
    expect(within(metricsRegion).getAllByText(/×$/u)[0]?.textContent).toBe(
      firstBankroll,
    );

    // Run Auto 100 spins -> total spins becomes 103
    await user.click(screen.getByRole("button", { name: "Auto 100 spins" }));
    expect(within(metricsRegion).getByText("103")).toBeVisible();

    // Jump straight into Round Replay
    await user.click(screen.getByRole("button", { name: "Inspect in Replay" }));
    expect(screen.getByRole("tab", { name: "Round replay" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByLabelText("Event timeline scrubber")).toBeVisible();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("steps and scrubs through Round Replay events and inspects paginated Archive Files", async () => {
    const user = userEvent.setup();
    render(<VerifierApp />);

    await user.click(
      screen.getByRole("button", { name: /Composed Features/i }),
    );

    // Round Replay stepping + scrubbing + speed toggle
    await user.click(screen.getByRole("tab", { name: "Round replay" }));
    const scrubber = screen.getByLabelText<HTMLInputElement>(
      "Event timeline scrubber",
    );
    expect(scrubber.value).toBe("0");

    await user.click(screen.getByRole("button", { name: "Step Forward" }));
    expect(scrubber.value).toBe("1");

    await user.click(screen.getByRole("button", { name: "Step Back" }));
    expect(scrubber.value).toBe("0");

    const maxFrame = Number(scrubber.max);
    expect(maxFrame).toBeGreaterThan(1);
    fireEvent.change(scrubber, { target: { value: String(maxFrame) } });
    expect(scrubber.value).toBe(String(maxFrame));

    await user.click(screen.getByRole("button", { name: "2×" }));
    expect(screen.getByRole("button", { name: "2×" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "Restart" }));
    expect(scrubber.value).toBe("0");

    // Archive Files tab inspection
    await user.click(screen.getByRole("tab", { name: "Files" }));
    const filesList = screen.getByLabelText("Verified archive files");
    expect(within(filesList).getByText("manifest.json")).toBeVisible();
    expect(within(filesList).getByText("pool.ndjson")).toBeVisible();
    expect(within(filesList).getByText("events.ndjson")).toBeVisible();

    await user.click(within(filesList).getByText("pool.ndjson"));
    expect(screen.getByText(/Records 1–/u)).toBeVisible();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("preserves Offline Playtest session state across Inspect in Replay and returning to Playtest", async () => {
    const user = userEvent.setup();
    render(<VerifierApp />);

    await user.click(
      screen.getByRole("button", { name: /Composed Features/i }),
    );
    await user.click(screen.getByRole("tab", { name: "Playtest" }));

    await user.click(screen.getByLabelText("Deterministic seed"));
    const seedInput = screen.getByLabelText("Deterministic seed value");
    await user.clear(seedInput);
    await user.type(seedInput, "preserve-state-seed");
    await user.click(screen.getByRole("button", { name: "Instant" }));

    const spinButton = screen.getByRole("button", { name: "Spin · 1×" });
    await user.click(spinButton);
    await user.click(spinButton);

    const metricsRegion = screen.getByLabelText("Playtest session metrics");
    const bankrollBefore =
      within(metricsRegion).getAllByText(/×$/u)[0]?.textContent;
    expect(within(metricsRegion).getByText("2")).toBeVisible();
    expect(screen.getByText("draw #2")).toBeVisible();

    // Jump into Round Replay and then switch back to Offline Playtest
    await user.click(screen.getByRole("button", { name: "Inspect in Replay" }));
    expect(screen.getByRole("tab", { name: "Round replay" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(screen.getByRole("tab", { name: "Playtest" }));
    const metricsAfter = screen.getByLabelText("Playtest session metrics");
    expect(within(metricsAfter).getAllByText(/×$/u)[0]?.textContent).toBe(
      bankrollBefore,
    );
    expect(within(metricsAfter).getByText("2")).toBeVisible();
    expect(screen.getByText("draw #2")).toBeVisible();
  });

  it("paginates .ndjson by byte slices without decoding the entire buffer and renders 0 records for empty NDJSON", async () => {
    const user = userEvent.setup();
    const lines = Array.from(
      { length: 60 },
      (_, idx) => `{"index":${idx + 1}}`,
    );
    const largeBytes = encodeUtf8(`${lines.join("\n")}\n`);
    const emptyBytes = new Uint8Array(0);
    const files: readonly ArchiveFileEntry[] = [
      {
        path: "events.ndjson",
        bytes: largeBytes.byteLength,
        sha256: sha256Hex(largeBytes),
        rawBytes: largeBytes,
      },
      {
        path: "empty.ndjson",
        bytes: 0,
        sha256: sha256Hex(emptyBytes),
        rawBytes: emptyBytes,
      },
    ];

    const decodeSpy = vi.spyOn(TextDecoder.prototype, "decode");
    try {
      render(<ArchiveFilesPanel files={files} />);

      expect(screen.getByText("Records 1–25 of 60")).toBeVisible();
      expect(screen.getByText(/1: \{"index":1\}/u)).toBeVisible();
      expect(screen.getByText(/25: \{"index":25\}/u)).toBeVisible();
      expect(screen.queryByText(/26: \{"index":26\}/u)).toBeNull();

      // Verify no decode call received the full NDJSON buffer.
      const decodedByteLengths = decodeSpy.mock.calls.map(([input]) =>
        input instanceof Uint8Array ? input.byteLength : -1,
      );
      expect(decodedByteLengths.length).toBeGreaterThan(0);
      expect(
        decodedByteLengths.every((len) => len < largeBytes.byteLength),
      ).toBe(true);

      await user.click(screen.getByRole("button", { name: "Next" }));
      expect(screen.getByText("Records 26–50 of 60")).toBeVisible();
      expect(screen.getByText(/26: \{"index":26\}/u)).toBeVisible();

      await user.click(
        within(screen.getByLabelText("Verified archive files")).getByText(
          "empty.ndjson",
        ),
      );
      expect(screen.getByText("0 records")).toBeVisible();
      expect(screen.queryByText(/Records 1–0/u)).toBeNull();
    } finally {
      decodeSpy.mockRestore();
    }
  });

  it("renders inline role=alert when PoolSampler construction or sampling throws PoolSamplerError", async () => {
    const user = userEvent.setup();
    const v2Bytes = BUNDLED_SAMPLES[0]!.getBytes();
    const verified = verifyArchive(v2Bytes);
    if (!verified.ok || verified.archive.kind !== "run-package") {
      throw new Error("Expected verified v2 sample archive");
    }
    const stats = computePoolStats(verified.archive);

    // 1. Construction error (empty pool) -> inline role="alert"
    const emptyPoolArchive: VerifiedRunArchive = {
      ...verified.archive,
      pool: [],
      rounds: [],
    };
    const { unmount } = render(
      <OfflinePlaytest
        archive={emptyPoolArchive}
        stats={stats}
        onInspectRound={vi.fn()}
      />,
    );
    const constructAlert = screen.getByRole("alert");
    expect(constructAlert).toHaveTextContent(
      /Cannot construct PoolSampler for empty pool/u,
    );
    unmount();

    // 2. Runtime sampling error -> inline role="alert" without crashing
    const sampleSpy = vi
      .spyOn(PoolSampler.prototype, "sampleRandom")
      .mockImplementationOnce(() => {
        throw new PoolSamplerError("Sampling rejection limit exceeded");
      });
    try {
      render(
        <OfflinePlaytest
          archive={verified.archive}
          stats={stats}
          onInspectRound={vi.fn()}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Spin · 1×" }));
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Sampling rejection limit exceeded/u,
      );
    } finally {
      sampleSpy.mockRestore();
    }
  });

  it("formats huge BigInt observed RTP and empty-state max payout without IEEE-754 precision loss", async () => {
    const user = userEvent.setup();
    const v2Bytes = BUNDLED_SAMPLES[0]!.getBytes();
    const verified = verifyArchive(v2Bytes);
    if (!verified.ok || verified.archive.kind !== "run-package") {
      throw new Error("Expected verified v2 sample archive");
    }
    const archive = verified.archive;
    const baseStats = computePoolStats(archive);
    const hugePayout = 10_000_000_000_000_001n * WAGER_UNITS;
    const hugeStats = { ...baseStats, maxPayout: hugePayout };

    const sampleSpy = vi
      .spyOn(PoolSampler.prototype, "sampleRandom")
      .mockImplementationOnce(() => ({
        poolIndex: 0,
        round: archive.rounds[0]!,
        probability: { numerator: 1n, denominator: 1n },
        payout: hugePayout,
        ordinal: archive.pool[0]!.ordinal,
        roundId: undefined,
        draw: 0n,
        drawAttempts: 1,
      }));
    try {
      render(
        <OfflinePlaytest
          archive={archive}
          stats={hugeStats}
          onInspectRound={vi.fn()}
        />,
      );

      // Empty-state theoretical max uses exact formatWagerMultiplier (no Number precision loss)
      expect(screen.getByText(/10000000000000001\.00×/u)).toBeVisible();

      // After 1 spin returning hugePayout on 1 wager, observed RTP preserves all significant digits
      await user.click(screen.getByRole("button", { name: "Instant" }));
      await user.click(screen.getByRole("button", { name: "Spin · 1×" }));
      expect(screen.getByText("1000000000000000100.00%")).toBeVisible();
    } finally {
      sampleSpy.mockRestore();
    }
  });

  it.each([
    { wager: WAGER_UNITS, bandLabel: "1× to 2×", bandId: "1x-2x" },
    { wager: 1_250_000n, bandLabel: "under 1× cost", bandId: "sub-1x" },
  ])(
    "labels the 1.00× payout relative to the $wager round wager",
    async ({ wager, bandLabel, bandId }) => {
      const user = userEvent.setup();
      const verified = verifyArchive(BUNDLED_SAMPLES[0]!.getBytes());
      if (!verified.ok || verified.archive.kind !== "run-package")
        throw new Error("Expected verified v2 sample archive");

      const archive: VerifiedRunArchive = { ...verified.archive, wager };
      const stats = computePoolStats(archive);
      const inspector = document.createElement("aside");
      document.body.append(inspector);
      const chrome = {
        isPhone: false,
        inspector,
        dock: null,
        openInspector: vi.fn(),
        closeInspector: vi.fn(),
      };
      const onInspectRound = vi.fn();
      try {
        const view = render(
          <SectionChrome.Provider value={chrome}>
            <PoolPanel
              archive={archive}
              stats={stats}
              onInspectRound={onInspectRound}
            />
          </SectionChrome.Provider>,
        );
        expect(within(view.container).getByText(bandLabel)).toBeVisible();
        await user.click(screen.getByRole("button", { name: "1.00×" }));
        expect(
          within(inspector).getByText("In the " + bandLabel + " band"),
        ).toBeVisible();
        await user.click(
          within(inspector).getByRole("button", { name: "Replay round #0" }),
        );
        expect(onInspectRound).toHaveBeenCalledWith(3);

        view.rerender(
          <RoundReplay
            archive={archive}
            selectedPoolIndex={3}
            onSelectPoolIndex={vi.fn()}
          />,
        );
        const filter = screen.getByRole("combobox", { name: "Payout" });
        const label = (id: string) =>
          within(filter).getByText(id, { exact: true });
        expect(label("0×")).toBeInTheDocument();
        for (const suffix of [
          "under 1×",
          "1× to 2×",
          "2× to 5×",
          "5× to 20×",
          "20× or more",
        ]) {
          expect(
            label(suffix + (wager === WAGER_UNITS ? "" : " cost")),
          ).toBeInTheDocument();
        }
        await user.selectOptions(filter, bandLabel);
        expect(filter).toHaveValue(bandId);
        expect(screen.getByText("2 matching")).toBeVisible();
        expect(screen.getByRole("combobox", { name: "Round" })).toHaveValue(
          "3",
        );
      } finally {
        inspector.remove();
      }
    },
  );

  it("formats zero, singular, and plural round counts in formatRoundCount and PoolPanel", () => {
    expect(formatRoundCount(0)).toBe("0 rounds");
    expect(formatRoundCount(1)).toBe("1 round");
    expect(formatRoundCount(2)).toBe("2 rounds");
    expect(formatRoundCount(1_250)).toBe("1,250 rounds");

    const verified = verifyArchive(BUNDLED_SAMPLES[0]!.getBytes());
    if (!verified.ok || verified.archive.kind !== "run-package") {
      throw new Error("Expected verified v2 sample archive");
    }
    const baseStats = computePoolStats(verified.archive);
    const stats = {
      ...baseStats,
      payoutBands: baseStats.payoutBands.map((band, index) => ({
        ...band,
        roundCount: index === 0 ? 1 : index === 1 ? 0 : 3,
      })),
      payoutTable: baseStats.payoutTable.map((entry, index) => ({
        ...entry,
        roundCount: index === 0 ? 1 : 4,
      })),
    };

    for (const isPhone of [false, true]) {
      const inspector = document.createElement("aside");
      document.body.append(inspector);
      const chrome = {
        isPhone,
        inspector,
        dock: null,
        openInspector: vi.fn(),
        closeInspector: vi.fn(),
      };
      try {
        const view = render(
          <SectionChrome.Provider value={chrome}>
            <PoolPanel
              archive={verified.archive}
              stats={stats}
              onInspectRound={vi.fn()}
            />
          </SectionChrome.Provider>,
        );
        expect(within(view.container).getByText("1 round")).toBeVisible();
        expect(within(view.container).getByText("0 rounds")).toBeVisible();
        expect(
          within(view.container).getAllByText("3 rounds").length,
        ).toBeGreaterThan(0);
        if (isPhone) {
          const rows = within(view.container).getAllByRole("button");
          expect(
            rows.some((row) => row.textContent?.includes("1 round ·")),
          ).toBe(true);
          expect(
            rows.some((row) => row.textContent?.includes("4 rounds ·")),
          ).toBe(true);
          expect(
            rows.some((row) => row.textContent?.includes("1 rounds")),
          ).toBe(false);
        }
        view.unmount();
      } finally {
        inspector.remove();
      }
    }
  });

  it("scales OfflinePlaytest starting virtual bankroll to 100× archive wager on AlternateWager archives", async () => {
    const user = userEvent.setup();
    const v2Bytes = BUNDLED_SAMPLES[0]!.getBytes();
    const verified = verifyArchive(v2Bytes);
    if (!verified.ok || verified.archive.kind !== "run-package") {
      throw new Error("Expected verified v2 sample archive");
    }
    const altWager = 1_250_000n;
    const altArchive: VerifiedRunArchive = {
      ...verified.archive,
      wager: altWager,
      wagerMode: { kind: "ante-bet", id: "ante-bet", cost: altWager },
    };
    const altStats = computePoolStats(altArchive);

    const sampleSpy = vi
      .spyOn(PoolSampler.prototype, "sampleRandom")
      .mockImplementationOnce(() => ({
        poolIndex: 0,
        round: altArchive.rounds[0]!,
        probability: { numerator: 1n, denominator: 1n },
        payout: 0n,
        ordinal: altArchive.pool[0]!.ordinal,
        roundId: undefined,
        draw: 0n,
        drawAttempts: 1,
      }));
    try {
      render(
        <OfflinePlaytest
          archive={altArchive}
          stats={altStats}
          onInspectRound={vi.fn()}
        />,
      );

      const metrics = screen.getByLabelText("Playtest session metrics");
      expect(within(metrics).getByText("125.00×")).toBeVisible();
      expect(within(metrics).getByText("+0.00×")).toBeVisible();

      await user.click(screen.getByRole("button", { name: "Instant" }));
      await user.click(screen.getByRole("button", { name: "Spin · 1.25×" }));
      expect(within(metrics).getByText("123.75×")).toBeVisible();
      expect(within(metrics).getByText("-1.25×")).toBeVisible();

      await user.click(screen.getByRole("button", { name: "Reset session" }));
      expect(within(metrics).getByText("125.00×")).toBeVisible();
      expect(within(metrics).getByText("+0.00×")).toBeVisible();
    } finally {
      sampleSpy.mockRestore();
    }
  });

  it("displays the real size of oversized rejected files and ignores stale async file.arrayBuffer() completions", async () => {
    render(<VerifierApp />);
    const input = screen.getByLabelText("Choose an Emotiona .tar archive");

    // 1. Oversized file displays real size (151.00 MiB) instead of 0 B
    const oversizedBytes = MAX_VERIFY_ARCHIVE_BYTES + 1024 * 1024;
    const oversizedFile = new File(["x"], "huge-export.tar", {
      type: "application/x-tar",
    });
    Object.defineProperty(oversizedFile, "size", { value: oversizedBytes });
    fireEvent.change(input, { target: { files: [oversizedFile] } });

    expect(screen.getByText("Verification failed")).toBeVisible();
    expect(
      screen.getByText("151.00 MiB · checked in this browser"),
    ).toBeVisible();
    expect(screen.queryByText("0 B")).toBeNull();

    // 2. Stale slow file.arrayBuffer() resolution after choosing a bundled sample
    //    or picking a second file through visible controls is ignored.
    const v2Bytes = BUNDLED_SAMPLES[0]!.getBytes();
    const v8Bytes = BUNDLED_SAMPLES[1]!.getBytes();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Clear" }));

    let resolveSlowForSample: ((buffer: ArrayBuffer) => void) | undefined;
    const slowFileForSample = new File(
      [new Uint8Array(16)],
      "slow-sample.tar",
      {
        type: "application/x-tar",
      },
    );
    Object.defineProperty(slowFileForSample, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveSlowForSample = resolve;
        }),
    });

    const user = userEvent.setup();
    fireEvent.change(input, { target: { files: [slowFileForSample] } });
    expect(screen.getByText("Reading archive locally…")).toBeVisible();
    // Nothing from oversizedFile remains while slowFileForSample is being read.
    expect(screen.queryByText("huge-export.tar")).toBeNull();

    // Visible Choose file and bundled sample buttons stay enabled during a read.
    const chooseFileBtn = screen.getByRole("button", { name: "Choose file" });
    const sampleBtn = screen.getByRole("button", {
      name: /Composed Features/i,
    });
    expect(chooseFileBtn).toBeEnabled();
    expect(sampleBtn).toBeEnabled();

    // Choosing a bundled sample during a pending read wins immediately.
    await user.click(sampleBtn);
    expect(screen.getByText("run-v8-composed-per-bucket.tar")).toBeVisible();

    const copyV2 = new Uint8Array(v2Bytes.byteLength);
    copyV2.set(v2Bytes);
    resolveSlowForSample?.(copyV2.buffer);
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByText("run-v8-composed-per-bucket.tar")).toBeVisible();
    expect(screen.queryByText("slow-sample.tar")).toBeNull();

    // Replacing a pending read via the visible Choose file control also lets the newest file win.
    await user.click(screen.getByRole("button", { name: "Clear" }));
    let resolveSlowForFile: ((buffer: ArrayBuffer) => void) | undefined;
    const slowFileForPicker = new File([new Uint8Array(16)], "stale-slow.tar", {
      type: "application/x-tar",
    });
    Object.defineProperty(slowFileForPicker, "arrayBuffer", {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveSlowForFile = resolve;
        }),
    });

    fireEvent.change(input, { target: { files: [slowFileForPicker] } });
    expect(screen.getByText("Reading archive locally…")).toBeVisible();

    const inputClickSpy = vi.spyOn(input, "click");
    await user.click(screen.getByRole("button", { name: "Choose file" }));
    expect(inputClickSpy).toHaveBeenCalledTimes(1);
    inputClickSpy.mockRestore();

    fireEvent.change(input, {
      target: {
        files: [makeTarFile(v8Bytes, "replacement-v8.tar")],
      },
    });
    expect(await screen.findByText("replacement-v8.tar")).toBeVisible();

    resolveSlowForFile?.(copyV2.buffer);
    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByText("replacement-v8.tar")).toBeVisible();
    expect(screen.queryByText("stale-slow.tar")).toBeNull();
  });

  it("reports exact listed digest counts, evaluator-keyed record caps, accurate skipped reasons, non-claiming Scope on failure, and accessible row statuses", async () => {
    const user = userEvent.setup();
    render(<VerifierApp />);

    // 1. Classic Lines (v2, non-composed): 4 listed files digested (excluding manifest.json), 256 KiB cap
    await user.click(screen.getByRole("button", { name: /Classic Lines/i }));
    const stages = screen.getByLabelText("Verification stages");
    const digestsRow = within(stages).getByRole("button", {
      name: /SHA-256 Digests.*Passed/i,
    });
    expect(
      within(stages).getByRole("button", {
        name: /Optional Supplements.*Not applicable/i,
      }),
    ).toBeVisible();

    await user.click(digestsRow);
    const inspector = screen.getByRole("complementary", {
      name: "Verification check details",
    });
    expect(within(inspector).getByText("4 of 4")).toBeVisible();
    expect(within(inspector).queryByText("5 of 5")).toBeNull();

    await user.click(
      within(stages).getByRole("button", { name: /Canonical JSON.*Passed/i }),
    );
    expect(within(inspector).getByText("256 KiB")).toBeVisible();

    // 2. Composed Features (v8, Evaluator 8 composed): 6 listed files digested, 2 MiB record cap
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await user.click(
      screen.getByRole("button", { name: /Composed Features/i }),
    );
    const v8Stages = screen.getByLabelText("Verification stages");
    const v8Inspector = screen.getByRole("complementary", {
      name: "Verification check details",
    });
    await user.click(
      within(v8Stages).getByRole("button", {
        name: /SHA-256 Digests.*Passed/i,
      }),
    );
    expect(within(v8Inspector).getByText("6 of 6")).toBeVisible();
    expect(within(v8Inspector).queryByText("7 of 7")).toBeNull();

    await user.click(
      within(v8Stages).getByRole("button", {
        name: /Canonical JSON.*Passed/i,
      }),
    );
    expect(within(v8Inspector).getByText("2 MiB")).toBeVisible();

    // Non-composed v8 archive still gets the 256 KiB cap (keyed on isComposed, not archive version)
    const verifiedV8 = verifyArchive(BUNDLED_SAMPLES[1]!.getBytes());
    if (!verifiedV8.ok || verifiedV8.archive.kind !== "run-package") {
      throw new Error("Expected verified v8 archive");
    }
    const nonComposedV8 = {
      ...verifiedV8,
      archive: {
        ...verifiedV8.archive,
        math: { ...verifiedV8.archive.math, isComposed: false },
      },
    };
    const canonicalRow = listChecks(nonComposedV8.report).find(
      (row) => row.id === "canonicalJson",
    )!;
    const nonComposedFacts = buildCheckFacts(
      canonicalRow,
      nonComposedV8,
      1024,
      null,
    );
    expect(nonComposedFacts).toContainEqual({
      label: "Record cap",
      value: "256 KiB",
    });

    // 3. Failure at eventLedger on a v2 archive with no optional supplements:
    //    supplements is "Not applicable" with the reader's reason, never "An earlier check failed".
    const eventLedgerFailBytes = buildEventLedgerFailureTar(
      BUNDLED_SAMPLES[0]!.getBytes(),
    );
    const eventLedgerCheck = verifyArchive(eventLedgerFailBytes);
    expect(
      summarizeChecks(listChecks(eventLedgerCheck.report), eventLedgerCheck.ok),
    ).toBe("1 failed · 1 not applicable");

    const input = screen.getByLabelText("Choose an Emotiona .tar archive");
    fireEvent.change(input, {
      target: {
        files: [makeTarFile(eventLedgerFailBytes, "bad-ledger.tar")],
      },
    });
    expect(await screen.findByText("Verification failed")).toBeVisible();

    const failStages = screen.getByLabelText("Verification stages");
    const failInspector = screen.getByRole("complementary", {
      name: "Verification check details",
    });
    expect(
      within(failStages).getByRole("button", {
        name: /Event Ledger.*Failed/i,
      }),
    ).toBeVisible();
    const skippedSupplements = within(failStages).getByRole("button", {
      name: /Optional Supplements.*Not applicable/i,
    });
    await user.click(skippedSupplements);
    expect(within(failInspector).getAllByText("Not applicable")).toHaveLength(
      2,
    );
    expect(
      within(failInspector).getByText(
        "No optional supplement files included in archive",
      ),
    ).toBeVisible();
    expect(
      within(failInspector).queryByText(/An earlier check failed/i),
    ).toBeNull();

    // 4. Scope on a failed archive must not say "Verified" or list unrun capabilities.
    await user.click(within(failInspector).getByRole("tab", { name: "Scope" }));
    expect(
      within(failInspector).queryByText("Verified offline in this browser"),
    ).toBeNull();
    expect(
      within(failInspector).queryByText(/Visual Kit manifest/i),
    ).toBeNull();
    expect(
      within(failInspector).getByText("What this browser checks"),
    ).toBeVisible();
    expect(
      within(failInspector).getByText(
        /This file failed offline checks at Event Ledger\./i,
      ),
    ).toBeVisible();

    // 5. Earlier failure (container/digests) marks blocked stages "Not run" and gives the reason.
    const tamperedBytes = new Uint8Array(BUNDLED_SAMPLES[0]!.getBytes());
    tamperedBytes[512 + 20] = (tamperedBytes[512 + 20]! ^ 0xff) & 0xff;
    fireEvent.change(input, {
      target: { files: [makeTarFile(tamperedBytes, "tampered-early.tar")] },
    });
    expect(await screen.findByText("tampered-early.tar")).toBeVisible();
    const earlyStages = screen.getByLabelText("Verification stages");
    const earlyInspector = screen.getByRole("complementary", {
      name: "Verification check details",
    });
    const unreachedLedger = within(earlyStages).getByRole("button", {
      name: /Event Ledger.*Not run/i,
    });
    await user.click(unreachedLedger);
    expect(
      within(earlyInspector).getByText(
        "An earlier check failed, so this check did not run.",
      ),
    ).toBeVisible();
    await user.click(
      within(earlyInspector).getByRole("tab", { name: "Scope" }),
    );
    expect(
      within(earlyInspector).queryByText("Verified offline in this browser"),
    ).toBeNull();
    expect(
      within(earlyInspector).getByText(/so later checks did not run\./i),
    ).toBeVisible();
  });

  it("traps focus inside the phone sheet and closes it permanently on viewport widening or section change", async () => {
    let matchesPhone = true;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches() {
        return query === "(max-width: 640px)" ? matchesPhone : false;
      },
      media: query,
      addEventListener: (
        _type: string,
        listener: (event: MediaQueryListEvent) => void,
      ) => {
        if (query === "(max-width: 640px)") listeners.add(listener);
      },
      removeEventListener: (
        _type: string,
        listener: (event: MediaQueryListEvent) => void,
      ) => {
        listeners.delete(listener);
      },
    }));

    function setPhoneWidth(next: boolean): void {
      matchesPhone = next;
      const event = { matches: next } as MediaQueryListEvent;
      for (const listener of listeners) {
        listener(event);
      }
    }

    const user = userEvent.setup();
    render(<VerifierApp />);

    await user.click(screen.getByRole("button", { name: /Classic Lines/i }));
    const ledgerRow = screen.getByRole("button", {
      name: /Event Ledger.*Passed/i,
    });
    await user.click(ledgerRow);

    const dialog = screen.getByRole("dialog", { name: "Event Ledger" });
    const checkTab = within(dialog).getByRole("tab", { name: "Check" });
    const scopeTab = within(dialog).getByRole("tab", { name: "Scope" });
    const closeBtn = within(dialog).getByRole("button", {
      name: "Close details",
    });
    const replayBtn = within(dialog).getByRole("button", {
      name: /Replay round 1/i,
    });

    // Initial focus is on Close details; Tab wraps through every focusable inside the sheet
    expect(closeBtn).toHaveFocus();
    await user.tab();
    expect(replayBtn).toHaveFocus();
    await user.tab();
    expect(checkTab).toHaveFocus();
    await user.tab({ shift: true });
    expect(replayBtn).toHaveFocus();
    await user.tab({ shift: true });
    expect(closeBtn).toHaveFocus();
    await user.tab({ shift: true });
    expect(scopeTab).toHaveFocus();

    // Widening past 640px closes the sheet permanently and keeps focus on an existing element
    act(() => {
      setPhoneWidth(false);
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.isConnected).toBe(true);
    expect(ledgerRow).toHaveFocus();

    // Shrinking back to <= 640px must NOT reopen the closed sheet
    act(() => {
      setPhoneWidth(true);
    });
    expect(screen.queryByRole("dialog")).toBeNull();

    // Changing section while sheet is open (Replay round 1) closes it permanently with valid focus
    await user.click(
      screen.getByRole("button", { name: /Event Ledger.*Passed/i }),
    );
    const reopenedDialog = screen.getByRole("dialog", {
      name: "Event Ledger",
    });
    await user.click(
      within(reopenedDialog).getByRole("button", { name: /Replay round 1/i }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    const replayTab = screen.getByRole("tab", { name: "Round replay" });
    expect(replayTab).toHaveAttribute("aria-selected", "true");
    expect(replayTab).toHaveFocus();

    // Returning to Checks must NOT reopen the sheet
    await user.click(screen.getByRole("tab", { name: "Checks" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("verifies and replays a real Rust-generated payOnce + untilNoWin verified archive in /verify", async () => {
    const tarBytes = new Uint8Array(
      readFileSync(
        resolve(
          import.meta.dirname,
          "../../../../../libs/emotiona/export/tests/fixtures/run-v8-pay-once-until-no-win.tar",
        ),
      ),
    );
    const verified = verifyArchive(tarBytes);
    expect(verified.ok).toBe(true);
    if (!verified.ok || verified.archive.kind !== "run-package") {
      throw new Error("Expected verified payOnce + untilNoWin run-package");
    }
    expect(verified.archive.math.hasUntilNoWin).toBe(true);
    expect(verified.archive.mathHash).toBe(
      "2e36b1cf7e0016dfe66fd1fdc996934f236c0d3359e4fcc720f8d9f708d91400",
    );

    const user = userEvent.setup();
    render(<VerifierApp />);

    const input = document.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    const file = new File([tarBytes], "run-v8-pay-once-until-no-win.tar", {
      type: "application/x-tar",
    });
    Object.defineProperty(file, "arrayBuffer", {
      value: () =>
        Promise.resolve(
          tarBytes.buffer.slice(
            tarBytes.byteOffset,
            tarBytes.byteOffset + tarBytes.byteLength,
          ),
        ),
    });
    fireEvent.change(input!, { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByText(/2e36b1cf/i)).toBeVisible();
    });
    expect(screen.getByText(/a2083ea0/i)).toBeVisible();
    expect(screen.getByText(/1741709f/i)).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Round replay" }));
    const winningIndex = verified.archive.rounds.findIndex(
      (r) => r["total"] === "18000000",
    );
    expect(winningIndex).toBeGreaterThanOrEqual(0);
    const roundSelect = screen.getByRole("combobox", { name: /round/i });
    await user.selectOptions(roundSelect, String(winningIndex));

    const frames = projectRoundTimeline(verified.archive, winningIndex);
    const cascadeStep = frames.find(
      (f) => f.transformation?.operation === "cascade",
    );
    expect(cascadeStep?.transformation?.removedPositions).toHaveLength(9);
    expect(screen.getAllByText(/18\.00×/).length).toBeGreaterThan(0);
  });
});
