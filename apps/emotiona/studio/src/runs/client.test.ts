import { createHash, webcrypto } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GenerationEvidenceError,
  GenerationOwnerError,
  readGenerationInput,
  reclassifyGenerationJob,
  refineGenerationWeights,
  requireGenerationOwner,
  saveGenerationDiversity,
  submitGeneration,
} from "./client";
import type { TrackRun } from "./draft-runs";

afterEach(() => vi.unstubAllGlobals());

it.each([false, true])(
  "reports invalid JSON in a generation input (verify bytes: %s)",
  async (verifyBytes) => {
    const body = '{"driver":';
    const digest = createHash("sha256").update(body).digest("hex");
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(body, { headers: { ETag: `"${digest}"` } }),
        ),
    );
    await expect(
      readGenerationInput(
        "a".repeat(32),
        new AbortController().signal,
        verifyBytes,
      ),
    ).rejects.toBeInstanceOf(GenerationEvidenceError);
  },
);

it("serializes ephemeral only when true on generation job submissions", async () => {
  const id = "b".repeat(32);
  const hash = "c".repeat(64);
  const fetchMock = vi.fn<
    (url: string, init?: RequestInit) => Promise<Response>
  >(() =>
    Promise.resolve(
      Response.json({
        id,
        state: "queued",
        cursor: 0,
        seedCount: 64,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
      }),
    ),
  );
  vi.stubGlobal("fetch", fetchMock);
  const base = {
    owner: "test",
    id,
    draft: { version: 1 },
    plan: { cap: "2000000" },
    settings: {
      seedPrefix: Array<number>(24).fill(0),
      seedBudget: 64,
      maxRetained: 64,
      evidenceSeeds: 0,
      enumerationLimit: 1,
    },
  };

  await submitGeneration(base, new AbortController().signal);
  await submitGeneration(
    { ...base, ephemeral: false },
    new AbortController().signal,
  );
  await submitGeneration(
    { ...base, ephemeral: true },
    new AbortController().signal,
  );

  const bodies = fetchMock.mock.calls.map(([, init]) => {
    if (typeof init?.body !== "string") throw new Error("Missing body");
    return JSON.parse(init.body) as Record<string, unknown>;
  });
  expect(bodies[0]).not.toHaveProperty("ephemeral");
  expect(bodies[1]).not.toHaveProperty("ephemeral");
  expect(bodies[2]?.ephemeral).toBe(true);
});

it("posts reclassify requests to the job reclassify endpoint", async () => {
  const sourceId = "a".repeat(32);
  const nextId = "b".repeat(32);
  const hash = "c".repeat(64);
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(
      JSON.stringify({
        id: nextId,
        state: "queued",
        cursor: 0,
        seedCount: 10_000,
        inputDigest: hash,
        snapshotHash: hash,
        expiresAt: null,
        failure: null,
      }),
      { status: 202 },
    ),
  );
  vi.stubGlobal("fetch", fetchMock);

  const job = await reclassifyGenerationJob(
    sourceId,
    {
      owner: "owner-1",
      id: nextId,
      mathHash: hash,
      plan: { cap: "5000000000" },
    },
    new AbortController().signal,
  );

  expect(job.id).toBe(nextId);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const firstCall = fetchMock.mock.calls[0];
  expect(firstCall?.[0]).toBe(`/api/generation/jobs/${sourceId}/reclassify`);
  const body = firstCall?.[1]?.body;
  if (typeof body !== "string") throw new Error("Missing body");
  expect(JSON.parse(body)).toEqual({
    owner: "owner-1",
    id: nextId,
    mathHash: hash,
    plan: { cap: "5000000000" },
  });
});

it("lists refined weights and diversity as runs derived from their source", async () => {
  const source = "a".repeat(32);
  const input = {
    owner: "owner",
    inputDigest: "b".repeat(64),
    resultDigest: "c".repeat(64),
    payout: "5",
  };
  const listed: (string | undefined)[][] = [];
  // Stops before the request, which has its own tests.
  const track: TrackRun = (id, _work, from) => {
    listed.push([id, from]);
    return Promise.reject(new Error("listed"));
  };
  vi.stubGlobal("crypto", webcrypto);
  const { signal } = new AbortController();
  await expect(
    refineGenerationWeights(source, { ...input, pins: {} }, signal, track),
  ).rejects.toThrow("listed");
  await expect(
    saveGenerationDiversity(source, input, null, signal, track),
  ).rejects.toThrow("listed");
  const id = expect.stringMatching(/^[0-9a-f]{32}$/u) as string;
  expect(listed).toEqual([
    [id, source],
    [id, source],
  ]);
});

describe("requireGenerationOwner and readGenerationInput integrity", () => {
  it("enforces matching signed-in owner and rejects signed-out or different accounts", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ username: "alice", role: "member" }),
      )
      .mockResolvedValueOnce(Response.json({ username: "bob", role: "member" }))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const { signal } = new AbortController();

    await expect(
      requireGenerationOwner("alice", signal),
    ).resolves.toBeUndefined();
    await expect(
      requireGenerationOwner("alice", signal),
    ).rejects.toBeInstanceOf(GenerationOwnerError);
    await expect(
      requireGenerationOwner("alice", signal),
    ).rejects.toBeInstanceOf(GenerationOwnerError);
  });

  it("rejects mismatched SHA-256 ETag bytes and missing or weak ETags on readGenerationInput", async () => {
    const body = '{"driver":"lines-generation-v1"}';
    const validDigest = createHash("sha256").update(body).digest("hex");
    const wrongDigest = "f".repeat(64);
    expect(wrongDigest).not.toBe(validDigest);

    vi.stubGlobal("crypto", webcrypto);
    const { signal } = new AbortController();
    const id = "a".repeat(32);

    // Control: matching strong ETag passes with verifyBytes = true.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(body, { headers: { ETag: `"${validDigest}"` } }),
        ),
    );
    await expect(readGenerationInput(id, signal, true)).resolves.toEqual({
      data: { driver: "lines-generation-v1" },
      digest: validDigest,
    });

    // Mismatched SHA-256 digest with verifyBytes = true fails closed.
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(body, { headers: { ETag: `"${wrongDigest}"` } }),
        ),
    );
    await expect(readGenerationInput(id, signal, true)).rejects.toBeInstanceOf(
      GenerationEvidenceError,
    );

    // Missing or weak ETag fails closed both with and without byte verification.
    for (const verifyBytes of [false, true]) {
      for (const headers of [
        {},
        { ETag: `W/"${validDigest}"` },
        { ETag: validDigest },
      ]) {
        vi.stubGlobal(
          "fetch",
          vi.fn().mockResolvedValue(new Response(body, { headers })),
        );
        await expect(
          readGenerationInput(id, signal, verifyBytes),
        ).rejects.toBeInstanceOf(GenerationEvidenceError);
      }
    }
  });
});
