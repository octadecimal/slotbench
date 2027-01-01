import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { verifyArchive } from "@emotiona/consumer";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as transport from "../auth/service-transport";
import { enableRoundCounter } from "../editor/grid-effects-editor";
import { fitHit, fitRtp } from "../fit/fit-ranking";
import { decodeGeneticProgress, decodeGeneticReport } from "../fit/fit-service";
import type { GeneticFitSettings } from "../fit/fit-settings";
import { decodeLinesDraft, type LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import * as resolution from "../round-contract/resolution";
import { RoundCounterAnalysisPanel } from "./round-counter-panel";

const GOLDEN_V10_TAR_PATH = resolve(
  import.meta.dirname,
  "../../../../../libs/emotiona/export/tests/fixtures/round-counter-v10.tar",
);

afterEach(() => {
  vi.restoreAllMocks();
});

function makeGolden12xDraft(capMicros = 12_000_000n): LinesDraft {
  const base = decodeLinesDraft(orchardLines);
  const templateSym = base.symbols[0]!;
  return {
    ...base,
    symbols: ["A", "B", "M", "W"].map((id) => ({
      ...templateSym,
      id,
      name: id,
      enabled: true,
    })),
    strips: [
      ["M", "B", "B", "B"],
      ["M", "B", "B", "B"],
      ["A", "B"],
      ["B"],
      ["B"],
    ],
    lines: [{ id: "mid", rows: [1, 1, 1, 1, 1], enabled: true }],
    awards: [{ symbolId: "A", count: 3, multiplier: "10" }],
    winRules: {
      between: "sum",
      stack: "highest",
      wilds: [{ symbolId: "W", excludes: [], ownPay: true }],
      multipliers: [],
      rules: [
        {
          id: "lines",
          kind: "line",
          direction: "left-to-right",
          minimum: 3,
          priority: 10,
          exclusive: false,
          overlap: true,
          within: "highest-per-path",
          symbols: [],
          awards: [],
        },
        {
          id: "crossing-prize",
          kind: "scatter",
          direction: "left-to-right",
          minimum: 1,
          priority: 5,
          exclusive: false,
          overlap: true,
          within: "highest",
          symbols: ["W"],
          awards: [{ count: 1, amount: "2000000" }],
        },
      ],
    },
    gridEffects: {
      repeat: "none",
      limit: 0,
      actions: [],
      roundCounter: {
        markerSymbolId: "M",
        wildSymbolId: "W",
        threshold: 7,
      },
    },
    targets: {
      cap: capMicros,
      zero: {
        share: { kind: "locked", value: { numerator: 3n, denominator: 4n } },
      },
      ranges: [
        {
          lower: 1n,
          upper: capMicros,
          share: { kind: "locked", value: { numerator: 1n, denominator: 4n } },
          exacts: [],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 1n, denominator: 1n },
            },
            mean: { numerator: 2n, denominator: 1n },
          },
        },
      ],
    },
  };
}

function makeCompatible12xDraft(capMicros: bigint): LinesDraft {
  const base = decodeLinesDraft(orchardLines);
  const compatible: LinesDraft = {
    ...base,
    strips: [
      ["cherry", "lemon", "bell", "star"],
      ["cherry", "lemon", "bell", "star"],
      ["cherry", "lemon", "bell"],
      ["lemon", "bell"],
      ["lemon", "bell"],
    ],
    awards: base.awards.filter((a) => a.symbolId !== "seven"),
    targets: {
      cap: capMicros,
      zero: {
        share: { kind: "locked", value: { numerator: 3n, denominator: 4n } },
      },
      ranges: [
        {
          lower: 1n,
          upper: capMicros,
          share: { kind: "locked", value: { numerator: 1n, denominator: 4n } },
          exacts: [],
          remainder: {
            share: {
              kind: "flexible",
              value: { numerator: 1n, denominator: 1n },
            },
            mean: { numerator: 2n, denominator: 1n },
          },
        },
      ],
    },
  };
  return enableRoundCounter(compatible);
}

function loadGolden() {
  const goldenBytes = new Uint8Array(readFileSync(GOLDEN_V10_TAR_PATH));
  const goldenChecked = verifyArchive(goldenBytes);
  expect(goldenChecked.ok).toBe(true);
  if (
    !goldenChecked.ok ||
    goldenChecked.archive.kind !== "round-counter-package"
  ) {
    throw new Error("Expected golden v10 round-counter package");
  }
  const golden = goldenChecked.archive;
  expect(golden.origin.resultDigest).not.toBe(golden.mathHash);

  const mockAnalysis = {
    markerSymbolId: golden.roundCounter.markerSymbolId,
    wildSymbolId: golden.roundCounter.wildSymbolId,
    threshold: golden.stateTable.threshold,
    totalCombinations: Number(golden.stateTable.totalCombinations),
    maxCombinedAward: golden.stateTable.maxCombinedAward.toString(),
    period: golden.stateTable.period,
    reachableStates: [...golden.stateTable.reachableStates],
    stationaryWeights: golden.stateTable.states.map((s) => ({
      numerator: s.stationaryWeight.numerator.toString(),
      denominator: s.stationaryWeight.denominator.toString(),
    })),
    transitions: golden.stateTable.states.map((s) =>
      s.exitProbabilities.map((p) => ({
        numerator: p.numerator.toString(),
        denominator: p.denominator.toString(),
      })),
    ),
    stateMeanReturns: golden.stateTable.states.map((s) => ({
      numerator: s.meanReturn.numerator.toString(),
      denominator: s.meanReturn.denominator.toString(),
    })),
    stateHitRates: golden.stateTable.states.map((s) => ({
      numerator: s.hitRate.numerator.toString(),
      denominator: s.hitRate.denominator.toString(),
    })),
    stateConversionRates: golden.stateTable.states.map(() => ({
      numerator: "1",
      denominator: "4",
    })),
    stationaryRtp: {
      numerator: golden.stateTable.stationaryRtp.numerator.toString(),
      denominator: golden.stateTable.stationaryRtp.denominator.toString(),
    },
    stationaryHitRate: {
      numerator: golden.stateTable.stationaryHitRate.numerator.toString(),
      denominator: golden.stateTable.stationaryHitRate.denominator.toString(),
    },
    stationaryConversionRate: { numerator: "1", denominator: "4" },
  };

  return { goldenBytes, golden, mockAnalysis };
}

function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function searchId(body: string) {
  const parsed: unknown = JSON.parse(body);
  if (
    !parsed ||
    typeof parsed !== "object" ||
    !("searchId" in parsed) ||
    typeof parsed.searchId !== "string"
  ) {
    throw new Error("The request names no search.");
  }
  return parsed.searchId;
}

function deferred<T>() {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const settle = (action: () => void) =>
  act(async () => {
    action();
    await new Promise((done) => setTimeout(done, 0));
  });

/** The panel over the golden v10 archive, with one run already approved. */
async function approvedRun() {
  const { goldenBytes, golden, mockAnalysis } = loadGolden();
  const saved = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:v10");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    () => undefined,
  );
  const realResolveLines = resolution.resolveLines;
  vi.spyOn(resolution, "resolveLines").mockImplementation(async (draft) => ({
    ...(await realResolveLines(draft)),
    mathHash: golden.mathHash,
  }));

  const approval = (runId: string = golden.origin.runId) =>
    json({
      runId,
      mathHash: golden.mathHash,
      resultDigest: golden.origin.resultDigest,
      packageHash: golden.packageHash,
      poolCount: golden.pool.length,
    });
  const ids: string[] = [];
  const searches: AbortSignal[] = [];
  const cancelled: string[] = [];
  const runs: Promise<Response>[] = [];
  const cancels: Promise<Response>[] = [];
  vi.spyOn(transport, "sendStudioRequest").mockImplementation(
    (url, body, signal) => {
      switch (url) {
        case "/api/studio/round-counter/analysis":
          return Promise.resolve(json(mockAnalysis));
        case "/api/studio/lines-feasibility":
          return Promise.resolve(json({ assessment: { blockers: [] } }));
        case "/api/studio/round-counter/runs":
          ids.push(searchId(body));
          searches.push(signal);
          return runs.shift() ?? Promise.resolve(approval());
        case "/api/studio/round-counter/runs/cancel":
          cancelled.push(searchId(body));
          return (
            cancels.shift() ?? Promise.resolve(json({ outcome: "stopped" }))
          );
        case "/api/studio/round-counter/package":
          return Promise.resolve(new Response(goldenBytes));
        default:
          throw new Error(`Unexpected request: ${url}`);
      }
    },
  );
  render(
    <RoundCounterAnalysisPanel
      draft={makeGolden12xDraft()}
      showPackageDownload
    />,
  );

  const button = (name: RegExp) => screen.getByRole("button", { name });
  const downloadButton = () =>
    button(/Download v10 state-conditioned package/iu);
  const says = (text: string | RegExp) =>
    waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(text));
  const generate = async () => {
    const start = await screen.findByRole("button", {
      name: /Generate & verify v10 pool/iu,
    });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
  };
  await generate();
  await says(/^Approved run /u);

  return {
    ids,
    searches,
    cancelled,
    approval,
    says,
    generate,
    downloadButton,
    nextRun: (reply: Promise<Response>) => runs.push(reply),
    nextCancel: (reply: Promise<Response>) => {
      reply.catch(() => undefined);
      cancels.push(reply);
    },
    minSeeds: (value: number) =>
      fireEvent.change(
        screen.getByLabelText("Min distinct seeds per positive group"),
        { target: { value: String(value) } },
      ),
    /** Downloads the first approved run, checked by the real reader. */
    async download() {
      saved.mockClear();
      await waitFor(() => expect(downloadButton()).toBeEnabled());
      fireEvent.click(downloadButton());
      await says(`Verified and downloaded approved run ${golden.origin.runId}`);
      expect(saved).toHaveBeenCalledTimes(1);
    },
  };
}

describe("RoundCounterAnalysisPanel export cap gate", () => {
  it("blocks download instead of silently raising cap when 2x cap is below 12x maxCombinedAward", async () => {
    const mockAnalysis = {
      markerSymbolId: "cherry",
      wildSymbolId: "seven",
      threshold: 7,
      totalCombinations: 32,
      maxCombinedAward: "12000000",
      period: 1,
      reachableStates: [0, 1, 2, 3, 4, 5, 6],
      stationaryWeights: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "7",
      })),
      transitions: Array.from({ length: 7 }, () =>
        Array.from({ length: 7 }, () => ({
          numerator: "1",
          denominator: "7",
        })),
      ),
      stateMeanReturns: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "2",
      })),
      stateHitRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stateConversionRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stationaryRtp: { numerator: "1", denominator: "2" },
      stationaryHitRate: { numerator: "1", denominator: "4" },
      stationaryConversionRate: { numerator: "1", denominator: "4" },
    };

    const reqSpy = vi
      .spyOn(transport, "sendStudioRequest")
      .mockImplementation((url) => {
        if (url === "/api/studio/round-counter/analysis") {
          return Promise.resolve(
            new Response(JSON.stringify(mockAnalysis), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ assessment: { blockers: [] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      });

    // Configure 2x cap on a 12x maxCombinedAward fixture -> MUST block!
    const draft2x = makeCompatible12xDraft(2_000_000n);
    render(<RoundCounterAnalysisPanel draft={draft2x} showPackageDownload />);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Export blocked.*2×.*below.*12\.00×/i,
      ),
    );
    const btn = screen.getByRole("button", {
      name: /Download v10 state-conditioned package/i,
    });
    expect(btn).toBeDisabled();
    // No package download request was sent with a silently raised cap!
    expect(
      reqSpy.mock.calls.some(
        ([url]) => url === "/api/studio/round-counter/package",
      ),
    ).toBe(false);
  });

  it("blocks download when Targets feasibility has unresolved blockers (e.g. reweighting-disabled)", async () => {
    const mockAnalysis = {
      markerSymbolId: "cherry",
      wildSymbolId: "seven",
      threshold: 7,
      totalCombinations: 32,
      maxCombinedAward: "12000000",
      period: 1,
      reachableStates: [0, 1, 2, 3, 4, 5, 6],
      stationaryWeights: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "7",
      })),
      transitions: Array.from({ length: 7 }, () =>
        Array.from({ length: 7 }, () => ({
          numerator: "1",
          denominator: "7",
        })),
      ),
      stateMeanReturns: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "2",
      })),
      stateHitRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stateConversionRates: Array.from({ length: 7 }, () => ({
        numerator: "1",
        denominator: "4",
      })),
      stationaryRtp: { numerator: "1", denominator: "2" },
      stationaryHitRate: { numerator: "1", denominator: "4" },
      stationaryConversionRate: { numerator: "1", denominator: "4" },
    };

    vi.spyOn(transport, "sendStudioRequest").mockImplementation((url) => {
      if (url === "/api/studio/round-counter/analysis") {
        return Promise.resolve(
          new Response(JSON.stringify(mockAnalysis), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            assessment: { blockers: [{ code: "reweighting-disabled" }] },
          }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        ),
      );
    });

    const draft12x = makeCompatible12xDraft(12_000_000n);
    render(<RoundCounterAnalysisPanel draft={draft12x} showPackageDownload />);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Export blocked by Targets.*reweighting is disabled/i,
      ),
    );
    expect(
      screen.getByRole("button", {
        name: /Download v10 state-conditioned package/i,
      }),
    ).toBeDisabled();
  });

  it("requires an approved generated run before download, binds runId/resultDigest/packageHash to the real Rust golden tar, and blocks mismatched run evidence", async () => {
    const { goldenBytes, golden, mockAnalysis } = loadGolden();

    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockReturnValue("blob:verified-v10");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      () => undefined,
    );
    const realResolveLines = resolution.resolveLines;
    vi.spyOn(resolution, "resolveLines").mockImplementation(async (json) => {
      const resolved = await realResolveLines(json);
      return { ...resolved, mathHash: golden.mathHash };
    });

    let runDigestToReturn = golden.origin.resultDigest;
    const reqSpy = vi
      .spyOn(transport, "sendStudioRequest")
      .mockImplementation((url) => {
        if (url === "/api/studio/round-counter/analysis") {
          return Promise.resolve(
            new Response(JSON.stringify(mockAnalysis), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (url === "/api/studio/lines-feasibility") {
          return Promise.resolve(
            new Response(JSON.stringify({ assessment: { blockers: [] } }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (url === "/api/studio/round-counter/runs") {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                runId: golden.origin.runId,
                mathHash: golden.mathHash,
                resultDigest: runDigestToReturn,
                packageHash: golden.packageHash,
                poolCount: golden.pool.length,
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
          );
        }
        if (url === "/api/studio/round-counter/package") {
          return Promise.resolve(
            new Response(goldenBytes, {
              status: 200,
              headers: {
                "content-type": "application/x-tar",
                "x-emotiona-package-hash": golden.packageHash,
                "x-emotiona-run-id": golden.origin.runId,
                "x-emotiona-result-digest": golden.origin.resultDigest,
              },
            }),
          );
        }
        throw new Error(`Unexpected request: ${url}`);
      });

    const draft = makeGolden12xDraft(12_000_000n);
    const { unmount } = render(
      <RoundCounterAnalysisPanel draft={draft} showPackageDownload />,
    );

    const generateBtn = await screen.findByRole("button", {
      name: /Generate & verify v10 pool/i,
    });
    const downloadBtn = screen.getByRole("button", {
      name: /Download v10 state-conditioned package/i,
    });
    await waitFor(() => expect(generateBtn).toBeEnabled());
    // Download MUST stay disabled until an approved generation run exists.
    expect(downloadBtn).toBeDisabled();

    fireEvent.click(generateBtn);
    await waitFor(() => expect(downloadBtn).toBeEnabled());
    expect(screen.getByRole("status")).toHaveTextContent(
      new RegExp(`Approved run ${golden.origin.runId} verified`, "i"),
    );

    fireEvent.click(downloadBtn);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        new RegExp(
          `Verified and downloaded approved run ${golden.origin.runId}`,
          "i",
        ),
      ),
    );
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

    // Verify the download request explicitly bound runId, resultDigest, and packageHash.
    const pkgCall = reqSpy.mock.calls.find(
      ([url]) => url === "/api/studio/round-counter/package",
    );
    expect(pkgCall).toBeDefined();
    const pkgPayload = JSON.parse(String(pkgCall?.[1])) as Record<
      string,
      unknown
    >;
    expect(pkgPayload["runId"]).toBe(golden.origin.runId);
    expect(pkgPayload["expectedResultDigest"]).toBe(golden.origin.resultDigest);
    expect(pkgPayload["expectedPackageHash"]).toBe(golden.packageHash);
    expect(pkgPayload["expectedMathHash"]).toBe(golden.mathHash);

    unmount();

    // Now return a different approved resultDigest while aggregate metrics stay identical -> MUST block download!
    createObjectUrlSpy.mockClear();
    runDigestToReturn = "c".repeat(64);
    render(<RoundCounterAnalysisPanel draft={draft} showPackageDownload />);
    const genBtn2 = await screen.findByRole("button", {
      name: /Generate & verify v10 pool/i,
    });
    const dlBtn2 = screen.getByRole("button", {
      name: /Download v10 state-conditioned package/i,
    });
    await waitFor(() => expect(genBtn2).toBeEnabled());
    fireEvent.click(genBtn2);
    await waitFor(() => expect(dlBtn2).toBeEnabled());
    fireEvent.click(dlBtn2);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        /disagrees with the approved run identity, pool digest/i,
      ),
    );
    expect(createObjectUrlSpy).not.toHaveBeenCalled();
  });

  it("cancels a running search from the button, a draft change or leaving the panel", async () => {
    const third = { numerator: "1", denominator: "3" };
    const states = Array.from({ length: 7 }, () => third);
    const mockAnalysis = {
      markerSymbolId: "cherry",
      wildSymbolId: "seven",
      threshold: 7,
      totalCombinations: 32,
      maxCombinedAward: "12000000",
      period: 1,
      reachableStates: [0, 1, 2, 3, 4, 5, 6],
      stationaryWeights: states,
      transitions: states.map(() => states),
      stateMeanReturns: states,
      stateHitRates: states,
      stateConversionRates: states,
      stationaryRtp: third,
      stationaryHitRate: third,
      stationaryConversionRate: third,
    };
    const searches: AbortSignal[] = [];
    const ids: string[] = [];
    const cancelled: string[] = [];
    vi.spyOn(transport, "sendStudioRequest").mockImplementation(
      (url, body, signal) => {
        if (url === "/api/studio/round-counter/runs/cancel") {
          cancelled.push(searchId(body));
          return Promise.resolve(json({ outcome: "stopped" }));
        }
        if (url === "/api/studio/round-counter/runs") {
          searches.push(signal);
          ids.push(searchId(body));
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          });
        }
        return Promise.resolve(
          new Response(
            JSON.stringify(
              url === "/api/studio/round-counter/analysis"
                ? mockAnalysis
                : { assessment: { blockers: [] } },
            ),
            { status: 200 },
          ),
        );
      },
    );
    const draft = makeCompatible12xDraft(12_000_000n);
    const view = render(
      <RoundCounterAnalysisPanel draft={draft} showPackageDownload />,
    );
    const generate = async () => {
      const button = await screen.findByRole("button", {
        name: /Generate & verify v10 pool/i,
      });
      await waitFor(() => expect(button).toBeEnabled());
      fireEvent.click(button);
    };
    expect(
      screen.queryByRole("button", { name: "Cancel generation" }),
    ).toBeNull();

    await generate();
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "Generation cancelled. Nothing was changed.",
      ),
    );
    expect(searches[0]?.aborted).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();

    await generate();
    view.rerender(
      <RoundCounterAnalysisPanel
        draft={makeCompatible12xDraft(13_000_000n)}
        showPackageDownload
      />,
    );
    expect(searches[1]?.aborted).toBe(true);

    await generate();
    window.dispatchEvent(new Event("pagehide"));
    expect(cancelled.at(-1)).toBe(ids[2]);
    view.unmount();
    expect(searches[2]?.aborted).toBe(true);
    expect(cancelled).toEqual([ids[0], ids[1], ids[2], ids[2]]);
    expect(new Set(ids).size).toBe(3);
  });

  it("keeps an approved run downloadable after a cancelled and an exhausted replacement", async () => {
    const studio = await approvedRun();

    studio.nextRun(deferred<Response>().promise);
    await studio.generate();
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    await studio.says("Generation cancelled. Nothing was changed.");
    expect(studio.cancelled).toEqual([studio.ids[1]]);
    await studio.download();

    const exhausted =
      "incomplete round-counter coverage for entry state 0. Nothing was changed.";
    studio.nextRun(
      Promise.resolve(json({ error: { message: exhausted } }, 422)),
    );
    await studio.generate();
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(exhausted),
    );
    await studio.download();
  });

  it("cancels on a midflight minimum change and ignores the late success", async () => {
    const studio = await approvedRun();
    const late = deferred<Response>();
    studio.nextRun(late.promise);
    await studio.generate();

    studio.minSeeds(3);
    expect(studio.searches[1]?.aborted).toBe(true);
    await studio.says(
      "Generation cancelled because the inputs changed. Nothing was changed.",
    );
    expect(studio.cancelled).toEqual([studio.ids[1]]);
    await settle(() => late.resolve(studio.approval("rcrun-late")));
    expect(screen.queryByText(/rcrun-late/u)).toBeNull();
    expect(studio.downloadButton()).toBeDisabled();

    studio.minSeeds(2);
    await studio.download();
  });

  it("does not call an already saved run cancelled", async () => {
    const studio = await approvedRun();
    const run = deferred<Response>();
    studio.nextRun(run.promise);
    studio.nextCancel(Promise.resolve(json({ outcome: "saved" })));
    await studio.generate();
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    await studio.says("Too late to cancel: the run was already saved.");
    expect(studio.searches[1]?.aborted).toBe(false);
    await settle(() => run.resolve(studio.approval()));
    await studio.says(/^Too late to cancel\. Approved run /u);
    await studio.download();

    // The run's reply can also beat the cancel's.
    const first = deferred<Response>();
    const cancel = deferred<Response>();
    studio.nextRun(first.promise);
    studio.nextCancel(cancel.promise);
    await studio.generate();
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    await settle(() => first.resolve(studio.approval()));
    await studio.says(/^Too late to cancel\. Approved run /u);
    await settle(() => cancel.resolve(json({ outcome: "saved" })));
    await studio.says(/^Too late to cancel\. Approved run /u);
  });

  it("says so when the saved run's reply is lost", async () => {
    const studio = await approvedRun();
    studio.nextRun(Promise.resolve(json({}, 502)));
    studio.nextCancel(Promise.resolve(json({ outcome: "saved" })));
    await studio.generate();
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "The run was saved, but Studio did not receive it. Generate again.",
      ),
    );
    await studio.download();
  });

  it.each([
    [
      "the server has no record of the search",
      () => Promise.resolve(json({ outcome: "unknown" })),
    ],
    ["the cancel fails", () => Promise.reject(new TypeError("offline"))],
  ])("does not claim nothing changed when %s", async (_case, reply) => {
    const studio = await approvedRun();
    studio.nextRun(deferred<Response>().promise);
    studio.nextCancel(reply());
    await studio.generate();
    fireEvent.click(screen.getByRole("button", { name: "Cancel generation" }));
    await studio.says(
      "Studio could not confirm the cancellation. A run may still be saved.",
    );
    expect(screen.queryByText(/Nothing was changed/u)).toBeNull();
    expect(studio.searches[1]?.aborted).toBe(true);
    await studio.download();
  });
});

describe("Exact stationary optimizer progress & report decoding (27 and >4096 stops)", () => {
  const mathHash = "a".repeat(64);
  const targetHash = "b".repeat(64);
  const settings: GeneticFitSettings = {
    config: {
      preset: "quick",
      generations: 2,
      populationSize: 4,
      trainingRounds: 32,
      holdoutRounds: 256,
      holdoutTopK: 4,
    },
    maxSeconds: 30,
    sampleSeed: new Array<number>(32).fill(1),
    cap: "20000000",
    targetRtp: "960000",
    targetHitPpm: 250_000,
    priority: { rtp: 100, hit: 0, edits: 0, diversity: 0 },
    awards: [],
    counts: [],
    ties: [],
    awardOrder: [],
    stopLocks: [],
    countLocks: [],
    stripArrangements: [],
    constraints: {
      requiredPayouts: [],
    },
  };

  for (const stopCount of [27, 6_561]) {
    it(`decodes exact stationary metrics cleanly for ${stopCount} stops`, () => {
      const exactMetrics = {
        rounds: stopCount,
        eligibleRounds: stopCount,
        hits: Math.floor(stopCount / 4),
        totalUnits: String(BigInt(stopCount) * 500_000n),
        distinctPayouts: 3,
        maxPayout: "12000000",
        exactRtp: { numerator: "234375", denominator: "576992" },
        exactHitRate: { numerator: "234375", denominator: "1153984" },
      };

      const progress = decodeGeneticProgress(
        {
          version: 2,
          driver: "lines-optimizer-v2",
          id: "job-1",
          snapshotHash: mathHash,
          state: "running",
          failure: null,
          phase: "evolving",
          cursor: 1,
          seedCount: 2,
          since: 0,
          method: "exact",
          trainingRounds: stopCount,
          holdoutRounds: 0,
          totalGenerations: 2,
          generationsCompleted: 1,
          holdoutSteps: 0,
          populationSize: 4,
          totalEvaluated: 4,
          uniqueEvaluated: 4,
          baselineTrainingMetrics: exactMetrics,
          rejections: {},
          generations: [],
        },
        { id: "job-1", mathHash, cap: 20_000_000n },
      );
      expect(progress.method).toBe("exact");
      expect(progress.trainingRounds).toBe(stopCount);
      expect(progress.baselineTrainingMetrics?.rounds).toBe(stopCount);
      expect(progress.baselineTrainingMetrics?.exactRtp).toEqual({
        numerator: "234375",
        denominator: "576992",
      });

      const report = decodeGeneticReport(
        {
          version: 2,
          driver: "lines-optimizer-v2",
          snapshotHash: mathHash,
          targetHash,
          method: "exact",
          support: {
            awards: [],
            counts: [],
            stripArrangements: [],
            ruleAwards: [],
            gridCollect: [],
            baseWeights: null,
            featureWeights: null,
            gridRefill: null,
            freeSpinsRules: null,
            modeGenes: {},
            blocks: [],
          },
          trainingRounds: stopCount,
          holdoutRounds: 0,
          totalGenerations: 2,
          generationsCompleted: 2,
          populationSize: 4,
          eligibleEdits: 1,
          priority: { rtp: 100, hit: 0, edits: 0, diversity: 0 },
          totalEvaluated: 8,
          uniqueEvaluated: 8,
          holdoutVerified: false,
          stopReason: "iteration-limit",
          baselineMetrics: exactMetrics,
          baselineTrainingMetrics: exactMetrics,
          ranked: [],
          rejections: {},
          generations: [],
        },
        { mathHash, targetHash, settings },
        { cursor: 2, seedCount: 2, failure: null },
      );
      expect(report.trainingRounds).toBe(stopCount);
      expect(report.baseline?.rounds).toBe(stopCount);
      expect(fitRtp(report.baseline!)).toEqual({
        numerator: 234375n,
        denominator: 576992n,
      });
      expect(fitHit(report.baseline!)).toEqual({
        numerator: 234375n,
        denominator: 1153984n,
      });
    });
  }

  it("continues to reject sampled trainingRounds > 4096", () => {
    expect(() =>
      decodeGeneticProgress(
        {
          version: 2,
          driver: "lines-optimizer-v2",
          id: "job-sampled",
          snapshotHash: mathHash,
          state: "running",
          failure: null,
          phase: "evolving",
          cursor: 1,
          seedCount: 2,
          since: 0,
          method: "sampled",
          trainingRounds: 6_561,
          holdoutRounds: 256,
          totalGenerations: 2,
          generationsCompleted: 1,
          holdoutSteps: 0,
          populationSize: 4,
          totalEvaluated: 4,
          uniqueEvaluated: 4,
          baselineTrainingMetrics: null,
          rejections: {},
          generations: [],
        },
        { id: "job-sampled", mathHash, cap: 20_000_000n },
      ),
    ).toThrow();
  });
});
