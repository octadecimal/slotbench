import { afterEach, describe, expect, it, vi } from "vitest";
import { GamesError } from "./client";
import type { OwnedEntry } from "./client";
import {
  createRevisionClient,
  encodeEditor,
  readEditor,
  revisionDefinition,
} from "./revision-client";
import { decodeLinesDraft, linesAuthoringJson } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";

const GAME_ID = "2feb45a0-513c-412f-8e22-2f7f30c5eff2";
const REV_1 = "b6a6979d-9bdc-46aa-9f31-3f7f7a4c1745";
const REV_2 = "3c9e7d1a-4b2f-4e8a-9c1d-5a6b7c8d9e0f";
const REV_3 = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OP_ID = "op-1";
const CONTEXT = "a".repeat(43);

function jsonResponse(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status });
}

function stubGamesFetch(
  handler: (operation: Record<string, unknown>) => unknown,
) {
  const operations: Record<string, unknown>[] = [];
  const fetchMock = vi.fn<typeof fetch>((input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    if (url === "/api/auth/me") {
      return Promise.resolve(
        jsonResponse({ username: "test", role: "member" }),
      );
    }
    if (init?.method === "GET" && url === "/api/games") {
      return Promise.resolve(jsonResponse({ version: 1, context: CONTEXT }));
    }
    if (typeof init?.body !== "string") {
      throw new Error("Missing request body");
    }
    const parsed = JSON.parse(init.body) as {
      operation: Record<string, unknown>;
    };
    operations.push(parsed.operation);
    return Promise.resolve(jsonResponse(handler(parsed.operation)));
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, operations };
}

function revisionRow(
  revisionId: string,
  name: string,
  draftVersion: number,
  createdAt: number,
) {
  return {
    gameId: GAME_ID,
    revisionId,
    name,
    draftVersion,
    shareVersion: 1,
    shared: false,
    showOwner: false,
    createdAt,
  };
}

const ownedEntry: OwnedEntry = {
  access: "owner",
  gameId: GAME_ID,
  owner: "test",
  title: "Alpha",
  visibility: "private",
  visibilityRevision: 1,
  contentRevision: 2,
  createdAt: 10,
  savedAt: 20,
  archivedAt: null,
  hasStudioDraft: true,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("readEditor", () => {
  it("accepts a matching editor and definition", async () => {
    const draft = decodeLinesDraft(orchardLines);
    const editor = encodeEditor(draft);

    await expect(
      readEditor({ editor, definition: linesAuthoringJson(draft) }),
    ).resolves.toEqual(draft);
    await expect(
      readEditor({ editor, definition: await revisionDefinition(draft) }),
    ).resolves.toEqual(draft);
  });

  it("rejects missing editor data", async () => {
    const draft = decodeLinesDraft(orchardLines);
    await expect(
      readEditor({ definition: await revisionDefinition(draft) }),
    ).rejects.toThrow(/predates the saved Lines editor/i);
  });

  it("rejects a tampered or desynced editor that disagrees with wire.definition", async () => {
    const draft = decodeLinesDraft(orchardLines);
    const tampered = decodeLinesDraft({
      ...draft,
      strips: [["cherry"], ["lemon"], ["bell"], ["star"], ["seven"]],
    });

    await expect(
      readEditor({
        editor: encodeEditor(tampered),
        definition: await revisionDefinition(draft),
      }),
    ).rejects.toThrow(/does not match the Lines definition/i);
  });
});

describe("createRevisionClient", () => {
  describe("share", () => {
    it("accepts a valid sharing receipt matching shared, showOwner, and shareVersion + 1", async () => {
      stubGamesFetch(() => ({
        gameId: GAME_ID,
        revisionId: REV_1,
        shared: true,
        showOwner: true,
        shareVersion: 3,
      }));
      const client = createRevisionClient("test");

      await expect(
        client.share(
          GAME_ID,
          { id: REV_1, shareVersion: 2 },
          1,
          { shared: true, showOwner: true },
          OP_ID,
        ),
      ).resolves.toBeUndefined();

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        revisionId: REV_1,
        shared: true,
        showOwner: false,
        shareVersion: 3,
      }));
      await expect(
        client.share(
          GAME_ID,
          { id: REV_1, shareVersion: 2 },
          1,
          { shared: true },
          OP_ID,
        ),
      ).resolves.toBeUndefined();
    });

    it("rejects receipts where showOwner, shared, or shareVersion disagrees", async () => {
      const client = createRevisionClient("test");

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        revisionId: REV_1,
        shared: true,
        showOwner: true,
        shareVersion: 3,
      }));
      await expect(
        client.share(
          GAME_ID,
          { id: REV_1, shareVersion: 2 },
          1,
          { shared: true },
          OP_ID,
        ),
      ).rejects.toThrow("Invalid sharing receipt.");

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        revisionId: REV_1,
        shared: true,
        showOwner: false,
        shareVersion: 3,
      }));
      await expect(
        client.share(
          GAME_ID,
          { id: REV_1, shareVersion: 2 },
          1,
          { shared: true, showOwner: true },
          OP_ID,
        ),
      ).rejects.toThrow("Invalid sharing receipt.");

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        revisionId: REV_1,
        shared: false,
        showOwner: false,
        shareVersion: 3,
      }));
      await expect(
        client.share(
          GAME_ID,
          { id: REV_1, shareVersion: 2 },
          1,
          { shared: true },
          OP_ID,
        ),
      ).rejects.toThrow("Invalid sharing receipt.");

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        revisionId: REV_1,
        shared: true,
        showOwner: false,
        shareVersion: 2,
      }));
      await expect(
        client.share(
          GAME_ID,
          { id: REV_1, shareVersion: 2 },
          1,
          { shared: true },
          OP_ID,
        ),
      ).rejects.toThrow("Invalid sharing receipt.");
    });
  });

  describe("setVisibility", () => {
    it("accepts a matching visibility receipt and rejects wrong visibility or visibilityRevision", async () => {
      const client = createRevisionClient("test");

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        visibility: "public",
        visibilityRevision: 2,
        contentRevision: 2,
      }));
      await expect(
        client.setVisibility(ownedEntry, "public", OP_ID),
      ).resolves.toEqual({
        gameId: GAME_ID,
        contentRevision: 2,
        visibility: "public",
        visibilityRevision: 2,
      });

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        visibility: "private",
        visibilityRevision: 2,
        contentRevision: 2,
      }));
      await expect(
        client.setVisibility(ownedEntry, "public", OP_ID),
      ).rejects.toThrow("Invalid visibility receipt.");

      stubGamesFetch(() => ({
        gameId: GAME_ID,
        visibility: "public",
        visibilityRevision: 1,
        contentRevision: 2,
      }));
      await expect(
        client.setVisibility(ownedEntry, "public", OP_ID),
      ).rejects.toThrow("Invalid visibility receipt.");
    });
  });

  describe("list", () => {
    it("walks multi-page cursors cleanly and combines pages", async () => {
      const { operations } = stubGamesFetch((operation) => {
        if (operation.before === undefined) {
          return {
            revisions: [
              revisionRow(REV_1, "First", 3, 300),
              revisionRow(REV_2, "Second", 2, 200),
            ],
            next: 20,
          };
        }
        return {
          revisions: [revisionRow(REV_3, "Third", 1, 100)],
          next: null,
        };
      });
      const client = createRevisionClient("test");

      const list = await client.list(GAME_ID);
      expect(list.map((rev) => rev.id)).toEqual([REV_1, REV_2, REV_3]);
      expect(operations).toEqual([
        { type: "revisions", gameId: GAME_ID },
        { type: "revisions", gameId: GAME_ID, before: 20 },
      ]);
    });

    it("rejects pages with more than 20 revisions", async () => {
      const tooMany = Array.from({ length: 21 }, (_, index) =>
        revisionRow(REV_1, `Rev ${index}`, index + 1, 100 + index),
      );
      stubGamesFetch(() => ({ revisions: tooMany, next: null }));
      const client = createRevisionClient("test");

      await expect(client.list(GAME_ID)).rejects.toThrow(
        "Invalid revisions response.",
      );
    });

    it("rejects non-monotonic cursors (next === 0 or next >= before)", async () => {
      const client = createRevisionClient("test");

      let zeroCalls = 0;
      const zeroStub = stubGamesFetch(() => {
        zeroCalls += 1;
        return zeroCalls === 1
          ? {
              revisions: [revisionRow(REV_1, "First", 1, 100)],
              next: 0,
            }
          : { revisions: [], next: null };
      });
      await expect(client.list(GAME_ID)).rejects.toThrow(
        "Invalid revision cursor.",
      );
      expect(zeroStub.operations).toHaveLength(1);

      let equalCalls = 0;
      const equalStub = stubGamesFetch(() => {
        equalCalls += 1;
        if (equalCalls === 1) {
          return {
            revisions: [revisionRow(REV_1, "First", 2, 200)],
            next: 20,
          };
        }
        if (equalCalls === 2) {
          return {
            revisions: [revisionRow(REV_2, "Second", 1, 100)],
            next: 20,
          };
        }
        return { revisions: [], next: null };
      });
      await expect(client.list(GAME_ID)).rejects.toThrow(
        "Invalid revision cursor.",
      );
      expect(equalStub.operations).toHaveLength(2);

      let increasingCalls = 0;
      const increasingStub = stubGamesFetch(() => {
        increasingCalls += 1;
        if (increasingCalls === 1) {
          return {
            revisions: [revisionRow(REV_1, "First", 2, 200)],
            next: 20,
          };
        }
        if (increasingCalls === 2) {
          return {
            revisions: [revisionRow(REV_2, "Second", 1, 100)],
            next: 25,
          };
        }
        return { revisions: [], next: null };
      });
      await expect(client.list(GAME_ID)).rejects.toThrow(
        "Invalid revision cursor.",
      );
      expect(increasingStub.operations).toHaveLength(2);
    });
  });

  describe("load and audience", () => {
    it("rejects responses with access !== 'owner'", async () => {
      stubGamesFetch(() => ({
        access: "public",
        gameId: GAME_ID,
        title: "Public game",
        owner: "other",
        publicRevision: 1,
        publicChangedAt: 50,
      }));
      const client = createRevisionClient("test");

      await expect(client.load(GAME_ID)).rejects.toMatchObject({
        code: "game_not_found",
        status: 404,
      } satisfies Partial<GamesError>);

      await expect(client.audience(GAME_ID)).rejects.toMatchObject({
        code: "game_not_found",
        status: 404,
      } satisfies Partial<GamesError>);
    });
  });
});
