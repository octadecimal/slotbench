import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { onUnauthenticated } from "../auth/client";
import { ParameterSweep } from "../analysis/parameter-sweep";
import { sweepParameters } from "../analysis/sweep";
import { generateActionState } from "../generation/actions";
import { Generate } from "../generation/generate";
import {
  createDraftRuns,
  DraftRunsProvider,
  unlinkedRunsKey,
} from "../runs/draft-runs";
import type { DraftRuns, LinkRuns } from "../runs/draft-runs";
import {
  GenerationSelectionProvider,
  useGenerationSelection,
} from "../runs/selection";
import { analyzeActionState } from "../model/analyze-actions";
import { createStudioDraft } from "../model/draft";
import { fitSession } from "../fit/fit-session";
import { FitView } from "../optimize/fit-view";
import { StudioViewerProvider } from "../stage-kit/viewer";
import { StudioHost } from "./host";
import type { PreviewHistoryProps } from "./host";
import { StudioSavedGameIdProvider } from "../stage-kit/saved-game-id";
import {
  StageInspectorHostProvider,
  StageInspectorPortalHosts,
  StageInspectorScopeProvider,
  useStageInspectorHost,
} from "../stage-kit/inspector-slot";
import type { Stage, StudioRegistry } from "../model/registry";
import {
  decodeLinesDraft,
  draftDimensions,
  linesAuthoringJson,
  resizeDraftDimensions,
} from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { onDemand } from "./on-demand";
import { studioRegistry } from "./production";
import { loadOnDemandCode } from "../tour/test-helpers";
import { decodeEditorJson, encodeEditor } from "../games/revision-client";
import {
  adoptRevisionParts,
  clearSavedDraftStorage,
  createPreviewPersistence,
  dedupeOwnedGames,
} from "./saved-history";
import { shareDialog } from "./saved-history/share-on-demand";
import { resetToasts } from "@slotbench/ui/toast";
import { DraftHistorySlot, StudioShell } from "./shell";
import { extractDraftAssetIds, themePresets } from "../model/theme-kit";

function deferred<T>() {
  let settle: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

const OWNER = "tester";
const CONTEXT = "c".repeat(43);
const GAME_1 = "11111111-1111-4111-8111-111111111111";
const GAME_2 = "22222222-2222-4222-8222-222222222222";
const GAME_3 = "33333333-3333-4333-8333-333333333333";
const GAME_NEW = "44444444-4444-4444-8444-444444444444";

interface GameRecord {
  gameId: string;
  title: string;
  owner: string;
  createdAt: number;
  savedAt: number;
  contentRevision: number;
  visibility: "public" | "private";
  visibilityRevision: number;
  archivedAt: number | null;
  hasStudioDraft: boolean;
  draftVersion: number;
  definition: string;
  editor: string;
}

function makeGame(
  gameId: string,
  title: string,
  overrides: Partial<GameRecord> = {},
): GameRecord {
  return {
    gameId,
    title,
    owner: OWNER,
    createdAt: 1_700_000_000,
    savedAt: 1_700_000_100,
    contentRevision: 1,
    visibility: "private",
    visibilityRevision: 1,
    archivedAt: null,
    hasStudioDraft: true,
    draftVersion: 1,
    definition: linesAuthoringJson(orchardLines),
    editor: encodeEditor(orchardLines),
    ...overrides,
  };
}

function toOwnerEntry(record: GameRecord) {
  return {
    access: "owner" as const,
    gameId: record.gameId,
    title: record.title,
    owner: record.owner,
    createdAt: record.createdAt,
    savedAt: record.savedAt,
    contentRevision: record.contentRevision,
    visibility: record.visibility,
    visibilityRevision: record.visibilityRevision,
    archivedAt: record.archivedAt,
    hasStudioDraft: record.hasStudioDraft,
  };
}

function toOwnerDetail(record: GameRecord) {
  return {
    ...toOwnerEntry(record),
    lastOpenedAt: null,
    working: {
      activeModel: "solar-ridge",
      view: "targets",
      selectedRunId: null,
      drafts: {},
    },
  };
}

type AssetHandler = (
  method: string,
  gameId: string,
  assetId: string | undefined,
) => Response;

type ApiOp = { type: string; [key: string]: unknown };

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

type Intercept = (
  op: ApiOp,
) => Response | Promise<Response | undefined> | undefined;

function createMockGamesServer(initial: GameRecord[]) {
  const games = new Map<string, GameRecord>(
    initial.map((item) => [item.gameId, { ...item }]),
  );
  const operations: ApiOp[] = [];
  let intercept: Intercept | undefined;
  let listPageSize = 20;
  let duplicateId = GAME_NEW;
  let createdId = GAME_NEW;
  let assetHandler: AssetHandler | undefined;

  const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const path = requestUrl(input);
    if (path === "/api/auth/me") {
      return Promise.resolve(
        Response.json({ username: OWNER, role: "member" }),
      );
    }
    const asset = /^\/api\/games\/([^/]+)\/assets(?:\/([^/]+))?$/u.exec(path);
    if (asset) {
      const response = assetHandler?.(
        init?.method ?? "GET",
        asset[1] ?? "",
        asset[2],
      );
      if (response) return Promise.resolve(response);
    }
    if (path !== "/api/games") {
      return Promise.resolve(new Response(null, { status: 404 }));
    }
    if (init?.method === "GET") {
      return Promise.resolve(
        Response.json({
          version: 1,
          context: CONTEXT,
          symbolDraftVersion: 1,
          reelDraftVersion: 1,
        }),
      );
    }
    if (typeof init?.body !== "string") {
      throw new Error("Missing /api/games POST body");
    }
    const { operation } = JSON.parse(init.body) as { operation: ApiOp };
    operations.push(operation);
    const custom = intercept?.(operation);
    return Promise.resolve(custom).then(
      (response) => response ?? handleOperation(operation),
    );
  });

  function handleOperation(operation: ApiOp): Response {
    switch (operation.type) {
      case "listStudioTemplates":
        return Response.json({ templates: [] });
      case "saveStudioTemplate":
        if (
          typeof operation.sourceGameId === "string" &&
          !games.has(operation.sourceGameId)
        ) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        return Response.json({
          templateId: "55555555-5555-4555-8555-555555555555",
          title: String(operation.title),
          createdAt: 1_700_000_500,
        });
      case "list": {
        const scope = String(operation.scope);
        const search =
          typeof operation.search === "string"
            ? operation.search.toLowerCase()
            : "";
        const allOwned = Array.from(games.values());
        const activeCount = allOwned.filter(
          (g) => g.archivedAt === null,
        ).length;
        const archivedCount = allOwned.filter(
          (g) => g.archivedAt !== null,
        ).length;
        const filtered = allOwned
          .filter((g) =>
            scope === "archived"
              ? g.archivedAt !== null
              : g.archivedAt === null,
          )
          .filter((g) => !search || g.title.toLowerCase().includes(search));
        const after = operation.after as
          { time: number; gameId: string } | undefined;
        let slice = filtered;
        if (after) {
          const idx = filtered.findIndex((g) => g.gameId === after.gameId);
          slice = idx >= 0 ? filtered.slice(idx + 1) : [];
        }
        const page = slice.slice(0, listPageSize);
        const hasMore = slice.length > listPageSize;
        const last = page.at(-1);
        return Response.json({
          games: page.map(toOwnerEntry),
          next:
            hasMore && last
              ? {
                  time:
                    scope === "archived"
                      ? (last.archivedAt ?? 0)
                      : last.savedAt,
                  gameId: last.gameId,
                }
              : null,
          counts: { active: activeCount, archived: archivedCount },
        });
      }
      case "detail":
      case "open": {
        const item = games.get(String(operation.gameId));
        if (!item) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        return Response.json(toOwnerDetail(item));
      }
      case "versionedDraft": {
        const item = games.get(String(operation.gameId));
        if (!item) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        return Response.json({
          gameId: item.gameId,
          draftVersion: item.draftVersion,
          definition: item.definition,
          editor: item.editor,
        });
      }
      case "revisions": {
        const item = games.get(String(operation.gameId));
        if (!item) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        return Response.json({ revisions: [], next: null });
      }
      case "create": {
        const id = createdId;
        const record = makeGame(id, String(operation.title), {
          draftVersion: 0,
        });
        games.set(id, record);
        return Response.json({
          gameId: id,
          contentRevision: 1,
          visibility: "private",
          visibilityRevision: 1,
        });
      }
      case "saveVersionedDraft": {
        const item = games.get(String(operation.gameId));
        if (!item) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        if (item.archivedAt !== null) {
          return Response.json(
            {
              error: {
                code: "game_archived",
                message: "Restore the archived game before making changes.",
                path: null,
              },
            },
            { status: 409 },
          );
        }
        item.draftVersion = Number(operation.expectedDraftVersion) + 1;
        item.definition = String(operation.definition);
        item.editor = String(operation.editor);
        item.savedAt += 10;
        return Response.json({
          gameId: item.gameId,
          draftVersion: item.draftVersion,
        });
      }
      case "renameGame": {
        const item = games.get(String(operation.gameId));
        if (!item) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        if (item.archivedAt !== null) {
          return Response.json(
            {
              error: {
                code: "game_archived",
                message: "Restore the archived game before making changes.",
                path: null,
              },
            },
            { status: 409 },
          );
        }
        item.title = String(operation.title);
        item.savedAt += 10;
        return Response.json({
          gameId: item.gameId,
          title: item.title,
          visibility: item.visibility,
          visibilityRevision: item.visibilityRevision,
          contentRevision: item.contentRevision,
          savedAt: item.savedAt,
          archivedAt: item.archivedAt,
        });
      }
      case "setArchived": {
        const item = games.get(String(operation.gameId));
        if (!item) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        const archived = Boolean(operation.archived);
        if (archived) {
          item.archivedAt = 1_700_000_900;
          if (item.visibility === "public") {
            item.visibility = "private";
            item.visibilityRevision += 1;
          }
        } else {
          item.archivedAt = null;
          item.savedAt += 20;
        }
        return Response.json({
          gameId: item.gameId,
          title: item.title,
          visibility: item.visibility,
          visibilityRevision: item.visibilityRevision,
          contentRevision: item.contentRevision,
          savedAt: item.savedAt,
          archivedAt: item.archivedAt,
        });
      }
      case "duplicateGame": {
        const source = games.get(String(operation.gameId));
        if (!source) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        const copy = makeGame(duplicateId, `${source.title} (Copy)`, {
          hasStudioDraft: source.hasStudioDraft,
          definition: source.definition,
          editor: source.editor,
          savedAt: source.savedAt + 30,
        });
        games.set(copy.gameId, copy);
        return Response.json({
          gameId: copy.gameId,
          title: copy.title,
          visibility: "private",
          visibilityRevision: 1,
          contentRevision: 2,
          savedAt: copy.savedAt,
          archivedAt: null,
          hasStudioDraft: copy.hasStudioDraft,
        });
      }
      case "deleteGame": {
        const id = String(operation.gameId);
        if (!games.has(id)) {
          return Response.json(
            {
              error: {
                code: "game_not_found",
                message: "Game or run not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        }
        games.delete(id);
        return Response.json({
          gameId: id,
          deleted: true,
          reclaimedJobs: 2,
          deferredJobs: 0,
          reclaimedExports: 1,
          deferredExports: 0,
        });
      }
      default:
        throw new Error(`Unexpected /api/games op: ${operation.type}`);
    }
  }

  vi.stubGlobal("fetch", fetchMock);
  return {
    games,
    operations,
    fetchMock,
    handleOperation,
    setIntercept: (fn?: Intercept) => {
      intercept = fn;
    },
    setAssets: (handler: AssetHandler) => {
      assetHandler = handler;
    },
    setPageSize: (size: number) => {
      listPageSize = size;
    },
    setDuplicateId: (id: string) => {
      duplicateId = id;
    },
    setCreatedId: (id: string) => {
      createdId = id;
    },
  };
}

async function expectCopiedDetails(
  user: ReturnType<typeof userEvent.setup>,
  details: string,
) {
  await user.click(screen.getByRole("button", { name: "Copy details" }));
  expect(await navigator.clipboard.readText()).toBe(details);
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

const onOpening = () => new AbortController().signal;

describe("SavedChooser lifecycle management", () => {
  it("makes list actions available while summary batches fail or finish out of order", async () => {
    const user = userEvent.setup();
    const alpha = makeGame(GAME_1, "Alpha Fruit");
    const beta = makeGame(GAME_2, "Beta Gems");
    const noDraft = makeGame(GAME_3, "No download", {
      hasStudioDraft: false,
    });
    const server = createMockGamesServer([alpha, beta, noDraft]);
    const initial = deferred<Response>();
    const searched = deferred<Response>();
    const failed = deferred<Response>();
    const pending = [initial, searched, failed].values();
    const summaryRequests: unknown[] = [];
    server.setIntercept((op) => {
      if (op.type !== "studioSummaries") return undefined;
      summaryRequests.push(op.games);
      return pending.next().value?.promise;
    });
    const reference = ({ gameId, savedAt, contentRevision }: GameRecord) => ({
      gameId,
      savedAt,
      contentRevision,
    });
    const reply = (game: GameRecord, targetRtp: number, generated: boolean) =>
      Response.json({
        games: [
          {
            ...reference(game),
            studioSummary: {
              reels: 5,
              rows: 3,
              winModel: "lines",
              targetRtp,
              generated,
            },
          },
        ],
      });
    const persistence = createPreviewPersistence(OWNER, () => null);
    render(<persistence.Chooser onOpening={onOpening} open={vi.fn()} />);

    expect(
      await screen.findByRole("button", { name: "Open Alpha Fruit" }),
    ).toBeEnabled();
    const actions = screen.getByRole("button", {
      name: "Actions for Alpha Fruit",
    });
    await user.click(actions);
    expect(
      screen.getByRole("button", { name: "Rename Alpha Fruit" }),
    ).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(
      screen.queryByText("Draft", { exact: true }),
    ).not.toBeInTheDocument();
    expect(summaryRequests).toHaveLength(1);
    expect(summaryRequests[0]).toEqual(
      expect.arrayContaining([reference(alpha), reference(beta)]),
    );
    expect(summaryRequests[0]).toHaveLength(2);

    const search = screen.getByRole("searchbox", {
      name: "Search saved games",
    });
    fireEvent.change(search, { target: { value: "Alpha" } });
    await waitFor(() => expect(summaryRequests).toHaveLength(2));
    expect(summaryRequests[1]).toEqual([reference(alpha)]);
    searched.settle(reply(alpha, 0.92, true));
    expect(await screen.findByText("92.00%")).toBeVisible();
    expect(screen.getByText("Generated", { exact: true })).toBeVisible();
    await act(async () => {
      initial.settle(reply(alpha, 0.75, false));
      await initial.promise;
    });
    expect(screen.getByText("92.00%")).toBeVisible();
    expect(screen.queryByText("75.00%")).not.toBeInTheDocument();

    fireEvent.change(search, { target: { value: "Beta" } });
    expect(
      await screen.findByRole("button", { name: "Open Beta Gems" }),
    ).toBeEnabled();
    expect(summaryRequests[2]).toEqual([reference(beta)]);
    await act(async () => {
      failed.settle(new Response(null, { status: 500 }));
      await failed.promise;
    });
    expect(
      screen.getByRole("button", { name: "Open Beta Gems" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Actions for Beta Gems" }),
    ).toBeEnabled();
    expect(
      screen.queryByText("Draft", { exact: true }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("92.00%")).not.toBeInTheDocument();
  });

  it("summarizes appended pages independently and discards results from the previous archive scope", async () => {
    const user = userEvent.setup();
    const first = makeGame(GAME_1, "Paged active");
    const second = makeGame(GAME_2, "Another active");
    const archived = makeGame(GAME_3, "Paged archived", {
      archivedAt: 1_700_000_500,
    });
    const server = createMockGamesServer([first, second, archived]);
    server.setPageSize(1);
    const initial = deferred<Response>();
    const reference = ({ gameId, savedAt, contentRevision }: GameRecord) => ({
      gameId,
      savedAt,
      contentRevision,
    });
    const reply = (game: GameRecord, targetRtp: number) =>
      Response.json({
        games: [
          {
            ...reference(game),
            studioSummary: {
              reels: 5,
              rows: 3,
              winModel: "lines",
              targetRtp,
              generated: false,
            },
          },
        ],
      });
    const requests: unknown[] = [];
    server.setIntercept((op) => {
      if (op.type !== "studioSummaries") return undefined;
      requests.push(op.games);
      if (op.scope === "archived") return reply(archived, 0.84);
      return requests.length === 1 ? initial.promise : reply(second, 0.93);
    });
    const persistence = createPreviewPersistence(OWNER, () => null);
    render(<persistence.Chooser onOpening={onOpening} open={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "More games" }));
    expect(await screen.findByText("93.00%")).toBeVisible();
    expect(requests).toEqual([[reference(first)], [reference(second)]]);
    expect(
      screen.getByRole("button", { name: "Open Paged active" }),
    ).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /^Archived\s*1$/ }));
    expect(await screen.findByText("84.00%")).toBeVisible();
    expect(requests[2]).toEqual([reference(archived)]);
    await act(async () => {
      initial.settle(reply(first, 0.75));
      await initial.promise;
    });
    expect(screen.getByText("84.00%")).toBeVisible();
    expect(screen.queryByText("75.00%")).not.toBeInTheDocument();
    expect(screen.queryByText("Paged active")).not.toBeInTheDocument();
  });

  it("refreshes a renamed row without dropping its search, loaded pages or pending siblings", async () => {
    const user = userEvent.setup();
    const alpha = makeGame(GAME_1, "Demo Alpha");
    const beta = makeGame(GAME_2, "Demo Beta");
    const gamma = makeGame(GAME_3, "Demo Gamma");
    const renamed = {
      ...alpha,
      title: "Demo Renamed",
      savedAt: alpha.savedAt + 10,
    };
    const server = createMockGamesServer([alpha, beta, gamma]);
    server.setPageSize(2);
    const initial = deferred<Response>();
    const reference = ({ gameId, savedAt, contentRevision }: GameRecord) => ({
      gameId,
      savedAt,
      contentRevision,
    });
    const summary = (game: GameRecord, targetRtp: number) => ({
      ...reference(game),
      studioSummary: {
        reels: 5,
        rows: 3,
        winModel: "lines",
        targetRtp,
        generated: false,
      },
    });
    const requests: unknown[] = [];
    let searching = false;
    server.setIntercept((op) => {
      if (op.type === "list") searching = op.search === "Demo";
      if (op.type !== "studioSummaries") return undefined;
      if (!searching) return Response.json({ games: [] });
      requests.push(op.games);
      if (requests.length === 1) return initial.promise;
      const games =
        requests.length === 2
          ? [summary(gamma, 0.93)]
          : [summary(renamed, 0.92)];
      return Response.json({ games });
    });
    const persistence = createPreviewPersistence(OWNER, () => null);
    render(<persistence.Chooser onOpening={onOpening} open={vi.fn()} />);
    const search = await screen.findByRole("searchbox", {
      name: "Search saved games",
    });
    fireEvent.change(search, { target: { value: "Demo" } });
    await waitFor(() => expect(requests).toHaveLength(1));
    await user.click(await screen.findByRole("button", { name: "More games" }));
    expect(await screen.findByText("93.00%")).toBeVisible();
    const listRequests = server.operations.filter(
      (op) => op.type === "list",
    ).length;

    async function renameGame(title: string, newTitle: string) {
      await user.click(
        screen.getByRole("button", { name: `Actions for ${title}` }),
      );
      await user.click(screen.getByRole("button", { name: `Rename ${title}` }));
      const dialog = await screen.findByRole("dialog", { name: "Rename game" });
      const name = within(dialog).getByRole("textbox", { name: "Game name" });
      await user.clear(name);
      await user.type(name, newTitle);
      await user.click(
        within(dialog).getByRole("button", { name: "Save name" }),
      );
      expect(
        await screen.findByRole("button", { name: `Open ${newTitle}` }),
      ).toBeEnabled();
    }

    await renameGame(alpha.title, renamed.title);
    expect(await screen.findByText("92.00%")).toBeVisible();
    expect(requests).toEqual([
      [reference(alpha), reference(beta)],
      [reference(gamma)],
      [reference(renamed)],
    ]);
    await act(async () => {
      initial.settle(
        Response.json({ games: [summary(alpha, 0.75), summary(beta, 0.84)] }),
      );
      await initial.promise;
    });
    expect(await screen.findByText("84.00%")).toBeVisible();
    expect(screen.queryByText("75.00%")).not.toBeInTheDocument();
    await renameGame(renamed.title, "Demo Again");
    expect(screen.getByText("92.00%")).toBeVisible();
    expect(screen.getByText("93.00%")).toBeVisible();
    expect(search).toHaveValue("Demo");
    expect(server.operations.filter((op) => op.type === "list")).toHaveLength(
      listRequests,
    );
    expect(requests).toHaveLength(3);
  });

  it("supports search, Active/Archived filtering with counts, pagination deduplication, rename, duplicate, archive/restore, and delete", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([
      makeGame(GAME_1, "Alpha Fruit", { visibility: "public" }),
      makeGame(GAME_2, "Beta Gems"),
      makeGame(GAME_3, "Old Archive", { archivedAt: 1_700_000_500 }),
    ]);
    const persistence = createPreviewPersistence(OWNER, () => null);
    const open = vi.fn();

    render(
      <div className="studio-preview">
        <persistence.Chooser onOpening={onOpening} open={open} />
      </div>,
    );

    // Active tab shows account-wide counts (2 Active, 1 Archived)
    const activeTab = await screen.findByRole("button", {
      name: /^Active\s*2$/,
    });
    const archivedTab = screen.getByRole("button", { name: /^Archived\s*1$/ });
    expect(activeTab).toHaveAttribute("aria-pressed", "true");
    expect(archivedTab).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Alpha Fruit")).toBeVisible();
    expect(screen.getByText("Beta Gems")).toBeVisible();
    expect(screen.queryByText("Old Archive")).not.toBeInTheDocument();

    // Search filters active list
    const searchInput = screen.getByRole("searchbox", {
      name: "Search saved games",
    });
    await user.type(searchInput, "Alpha");
    await waitFor(() =>
      expect(screen.queryByText("Beta Gems")).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Alpha Fruit")).toBeVisible();
    await user.clear(searchInput);
    expect(await screen.findByText("Beta Gems")).toBeVisible();

    // Rename via Radix Dialog
    await user.click(
      screen.getByRole("button", { name: "Actions for Beta Gems" }),
    );
    await user.click(screen.getByRole("button", { name: "Rename Beta Gems" }));
    const renameDialog = await screen.findByRole("dialog", {
      name: "Rename game",
    });
    const nameInput = within(renameDialog).getByRole("textbox", {
      name: "Game name",
    });
    await user.clear(nameInput);
    await user.type(nameInput, "Beta Deluxe");
    await user.click(
      within(renameDialog).getByRole("button", { name: "Save name" }),
    );
    expect(await screen.findByText("Beta Deluxe")).toBeVisible();
    expect(
      server.operations.some(
        (op) =>
          op.type === "renameGame" &&
          op.gameId === GAME_2 &&
          op.title === "Beta Deluxe",
      ),
    ).toBe(true);

    // Public archive prompts confirmation noting visibility/share revocation
    await user.click(
      screen.getByRole("button", { name: "Actions for Alpha Fruit" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Archive Alpha Fruit" }),
    );
    const archiveDialog = await screen.findByRole("alertdialog");
    expect(archiveDialog).toHaveTextContent(
      /switches its visibility to private, and revokes access/i,
    );
    await user.click(
      within(archiveDialog).getByRole("button", { name: "Archive game" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Alpha Fruit")).not.toBeInTheDocument(),
    );

    // Switch to Archived tab: verify Restore & Open, Restore, Duplicate & Open, Delete permanently (no plain Open)
    await user.click(screen.getByRole("button", { name: /^Archived\s*2$/ }));
    expect(await screen.findByText("Old Archive")).toBeVisible();
    expect(screen.getByText("Alpha Fruit")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Open Old Archive" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Actions for Old Archive" }),
    );
    expect(
      screen.getByRole("button", { name: "Restore and open Old Archive" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");

    // Restore Alpha Fruit
    await user.click(
      screen.getByRole("button", { name: "Actions for Alpha Fruit" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Restore Alpha Fruit" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Alpha Fruit")).not.toBeInTheDocument(),
    );

    // Delete permanently: cancel first, then confirm and verify localStorage cleared
    localStorage.setItem(
      `emotiona:studio:revision:${OWNER}:${GAME_3}`,
      "rev-1",
    );
    localStorage.setItem(
      `emotiona:studio-preview:${OWNER}:stage:${GAME_3}`,
      "targets",
    );
    await user.click(
      screen.getByRole("button", { name: "Actions for Old Archive" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Delete Old Archive" }),
    );
    const deleteDialog = await screen.findByRole("alertdialog");
    expect(deleteDialog).toHaveTextContent(
      /Delete “Old Archive” permanently\?/,
    );
    expect(deleteDialog).toHaveTextContent(
      /generation runs or exports linked to this saved game \(active downloads finish first\)/i,
    );
    expect(deleteDialog).toHaveTextContent(
      /including runs made before its first save/i,
    );
    expect(deleteDialog).toHaveTextContent(
      /\. Independent copies and personal templates stay intact/,
    );
    await user.click(
      within(deleteDialog).getByRole("button", { name: "Cancel" }),
    );
    expect(server.games.has(GAME_3)).toBe(true);

    await user.click(
      screen.getByRole("button", { name: "Actions for Old Archive" }),
    );
    await user.click(
      screen.getByRole("button", { name: "Delete Old Archive" }),
    );
    const confirmDelete = await screen.findByRole("alertdialog");
    await user.click(
      within(confirmDelete).getByRole("button", {
        name: "Delete permanently",
      }),
    );
    await waitFor(() =>
      expect(screen.queryByText("Old Archive")).not.toBeInTheDocument(),
    );
    expect(server.games.has(GAME_3)).toBe(false);
    expect(
      localStorage.getItem(`emotiona:studio:revision:${OWNER}:${GAME_3}`),
    ).toBeNull();
    expect(
      localStorage.getItem(`emotiona:studio-preview:${OWNER}:stage:${GAME_3}`),
    ).toBeNull();
  });

  it("deduplicates paginated rows by gameId on concurrent saves", async () => {
    const user = userEvent.setup();
    const g1 = makeGame(GAME_1, "First");
    const g2 = makeGame(GAME_2, "Second");
    const server = createMockGamesServer([g1, g2]);
    let pageCalls = 0;
    server.setIntercept((op) => {
      if (op.type !== "list") return undefined;
      pageCalls += 1;
      if (pageCalls === 1) {
        return Response.json({
          games: [toOwnerEntry(g1)],
          next: { time: g1.savedAt, gameId: g1.gameId },
          counts: { active: 2, archived: 0 },
        });
      }
      // Second page overlaps GAME_1 (simulating concurrent save) and adds GAME_2
      return Response.json({
        games: [toOwnerEntry(g1), toOwnerEntry(g2)],
        next: null,
        counts: { active: 2, archived: 0 },
      });
    });

    const persistence = createPreviewPersistence(OWNER, () => null);
    render(
      <div className="studio-preview">
        <persistence.Chooser onOpening={onOpening} open={vi.fn()} />
      </div>,
    );
    expect(await screen.findByText("First")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "More games" }));
    expect(await screen.findByText("Second")).toBeVisible();
    expect(screen.getAllByText("First")).toHaveLength(1);
    expect(
      dedupeOwnedGames(
        [toOwnerEntry(g1)],
        [toOwnerEntry(g1), toOwnerEntry(g2)],
      ).map((e) => e.gameId),
    ).toEqual([GAME_1, GAME_2]);
  });

  it("shows a Welcome recovery card on archived ?studio-draft deep links and supports Restore & Open", async () => {
    const user = userEvent.setup();
    createMockGamesServer([
      makeGame(GAME_3, "Archived Gem", { archivedAt: 1_700_000_500 }),
    ]);
    window.history.replaceState(null, "", `/?studio-draft=${GAME_3}`);
    const persistence = createPreviewPersistence(OWNER, () => null);

    render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={persistence}
      />,
    );

    const card = await screen.findByRole("region", {
      name: "Archived saved game",
    });
    expect(card).toHaveTextContent("Archived Gem");
    expect(
      within(card).getByRole("button", { name: "Restore & Open" }),
    ).toBeVisible();
    expect(
      within(card).getByRole("button", { name: "Duplicate" }),
    ).toBeVisible();
    expect(
      within(card).getByRole("button", { name: "Delete permanently" }),
    ).toBeVisible();

    await user.click(
      within(card).getByRole("button", { name: "Restore & Open" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Game overview" }),
    ).toBeVisible();
  });

  it("clears the stale scope list when switching scopes fails and recovers with Try again", async () => {
    const user = userEvent.setup();
    const g1 = makeGame(GAME_1, "Keep Visible");
    const server = createMockGamesServer([g1]);
    let failArchived = true;
    server.setIntercept((op) => {
      if (op.type === "list" && op.scope === "archived" && failArchived) {
        failArchived = false;
        return Response.json(
          {
            error: {
              code: "internal_error",
              message: "Could not load saved games.",
              path: null,
            },
          },
          { status: 500 },
        );
      }
      return undefined;
    });

    const persistence = createPreviewPersistence(OWNER, () => null);
    render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={persistence}
      />,
    );

    expect(
      await screen.findByRole("button", { name: "Open Keep Visible" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: /^Archived/u }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your saved games didn’t load",
    );
    await expectCopiedDetails(user, "Could not load saved games.");
    expect(
      screen.queryByRole("button", { name: "Open Keep Visible" }),
    ).toBeNull();
    expect(screen.queryByText("Loading saved games…")).toBeNull();
    expect(screen.queryByText("No archived games.")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No archived games.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps an already loaded saved games list when a search in the same scope fails and recovers with Try again", async () => {
    const user = userEvent.setup();
    const g1 = makeGame(GAME_1, "Keep Visible");
    const g2 = makeGame(GAME_2, "Other Game");
    const server = createMockGamesServer([g1, g2]);
    let failSearch = true;
    server.setIntercept((op) => {
      if (
        op.type === "list" &&
        op.scope === "owned" &&
        op.search === "Keep" &&
        failSearch
      ) {
        failSearch = false;
        return Response.json(
          {
            error: {
              code: "internal_error",
              message: "Could not load saved games.",
              path: null,
            },
          },
          { status: 500 },
        );
      }
      return undefined;
    });

    const persistence = createPreviewPersistence(OWNER, () => null);
    render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={persistence}
      />,
    );

    expect(
      await screen.findByRole("button", { name: "Open Keep Visible" }),
    ).toBeVisible();

    await user.type(screen.getByLabelText("Search saved games"), "Keep");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your saved games didn’t load",
    );
    await expectCopiedDetails(user, "Could not load saved games.");
    expect(
      screen.getByRole("button", { name: "Open Keep Visible" }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Open Other Game" }),
      ).toBeNull();
    });
    expect(
      screen.getByRole("button", { name: "Open Keep Visible" }),
    ).toBeVisible();
  });

  it("ignores stale More games responses after scope change and hides stale-scope rows while switching tabs", async () => {
    const user = userEvent.setup();
    const g1 = makeGame(GAME_1, "Active One");
    const g2 = makeGame(GAME_2, "Active Two");
    const g3 = makeGame(GAME_3, "Archived Three", {
      archivedAt: 1_700_000_500,
    });
    const server = createMockGamesServer([g1, g2, g3]);
    const morePage = deferred<Response>();
    const archivedLoad = deferred<Response>();

    server.setIntercept((op) => {
      if (op.type !== "list") return undefined;
      if (op.scope === "owned" && !op.after) {
        return Response.json({
          games: [toOwnerEntry(g1)],
          next: { time: g1.savedAt, gameId: g1.gameId },
          counts: { active: 2, archived: 1 },
        });
      }
      if (op.scope === "owned" && op.after) {
        return morePage.promise;
      }
      if (op.scope === "archived") {
        return archivedLoad.promise;
      }
      return undefined;
    });

    const persistence = createPreviewPersistence(OWNER, () => null);
    render(
      <div className="studio-preview">
        <persistence.Chooser onOpening={onOpening} open={vi.fn()} />
      </div>,
    );

    expect(await screen.findByText("Active One")).toBeVisible();

    // Start slow "More games" request, then switch to Archived before it settles
    await user.click(screen.getByRole("button", { name: "More games" }));
    await user.click(screen.getByRole("button", { name: /^Archived\s*1$/ }));

    // While Archived is loading, Active One must NOT be rendered with Archived Restore buttons
    expect(screen.queryByText("Active One")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Restore/i }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Loading saved games…")).toBeVisible();

    // Resolve the Archived scope load
    archivedLoad.settle(
      Response.json({
        games: [toOwnerEntry(g3)],
        next: null,
        counts: { active: 2, archived: 1 },
      }),
    );
    expect(await screen.findByText("Archived Three")).toBeVisible();

    // Now resolve the stale "More games" response from the previous Active scope
    morePage.settle(
      Response.json({
        games: [toOwnerEntry(g2)],
        next: { time: g2.savedAt, gameId: g2.gameId },
        counts: { active: 2, archived: 1 },
      }),
    );
    await new Promise((resolve) => window.setTimeout(resolve, 20));

    // Stale Active Two must NOT be appended into Archived, and More games must stay absent
    expect(screen.queryByText("Active Two")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "More games" }),
    ).not.toBeInTheDocument();
  });
});

const NO_DRAFT_MESSAGE =
  "This game has no Studio draft, so it can't be opened. Its saved data is kept. You can rename, archive or delete it under Saved games.";

function withoutStudioDraft(
  gameId: string,
  title: string,
  overrides: Partial<GameRecord> = {},
) {
  return makeGame(gameId, title, {
    hasStudioDraft: false,
    draftVersion: 0,
    definition: "",
    editor: "",
    ...overrides,
  });
}

function renderHost() {
  const persistence = createPreviewPersistence(OWNER, () => null);
  render(
    <StudioHost
      registry={studioRegistry}
      viewer={OWNER}
      persistence={persistence}
    />,
  );
}

const draftParam = () =>
  new URLSearchParams(window.location.search).get("studio-draft");

describe("saved games without a Studio draft", () => {
  it("labels their rows and offers no way to open them", async () => {
    const user = userEvent.setup();
    createMockGamesServer([
      withoutStudioDraft(GAME_1, "Old Reels"),
      withoutStudioDraft(GAME_2, "Old Archive", {
        archivedAt: 1_700_000_500,
      }),
    ]);
    const persistence = createPreviewPersistence(OWNER, () => null);
    render(<persistence.Chooser onOpening={onOpening} open={vi.fn()} />);

    const active = await screen.findByRole("table", {
      name: "Active saved games",
    });
    expect(within(active).getByText("No Studio draft")).toBeVisible();
    expect(
      within(active).queryByRole("button", { name: "Open Old Reels" }),
    ).toBeNull();
    await user.click(
      within(active).getByRole("button", { name: "Actions for Old Reels" }),
    );
    const actions = screen.getByRole("dialog", {
      name: "Actions for Old Reels",
    });
    for (const action of ["Rename", "Duplicate", "Archive", "Delete"])
      expect(
        within(actions).getByRole("button", { name: `${action} Old Reels` }),
      ).toBeEnabled();

    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Archived/u }));
    const archived = await screen.findByRole("table", {
      name: "Archived saved games",
    });
    expect(within(archived).getByText("No Studio draft")).toBeVisible();
    await user.click(
      within(archived).getByRole("button", { name: "Actions for Old Archive" }),
    );
    const archiveActions = screen.getByRole("dialog", {
      name: "Actions for Old Archive",
    });
    expect(
      within(archiveActions).queryByRole("button", {
        name: /(?:Restore|Duplicate) and open/u,
      }),
    ).toBeNull();
    for (const action of ["Restore", "Delete"])
      expect(
        within(archiveActions).getByRole("button", {
          name: `${action} Old Archive`,
        }),
      ).toBeEnabled();
  });

  it("removes a failed link from the URL after explaining why", async () => {
    const server = createMockGamesServer([
      withoutStudioDraft(GAME_1, "Old Reels"),
    ]);
    window.history.replaceState(null, "", `/?studio-draft=${GAME_1}`);
    renderHost();

    expect(await screen.findByText(NO_DRAFT_MESSAGE)).toHaveAttribute(
      "role",
      "alert",
    );
    expect(draftParam()).toBeNull();
    expect(screen.getByRole("heading", { name: "Your games" })).toBeVisible();
    // Only reads, and one load: the game is left as it was.
    expect(
      server.operations
        .map(({ type }) => type)
        .filter((type) => !["list", "listStudioTemplates"].includes(type)),
    ).toEqual(["detail", "versionedDraft"]);
  });

  it("keeps a link whose load failed for another reason", async () => {
    const server = createMockGamesServer([makeGame(GAME_1, "Alpha")]);
    server.setIntercept((operation) =>
      operation.type === "detail"
        ? Response.json(
            {
              error: {
                code: "internal_error",
                message: "Draft read interrupted.",
                path: null,
              },
            },
            { status: 500 },
          )
        : undefined,
    );
    window.history.replaceState(null, "", `/?studio-draft=${GAME_1}`);
    renderHost();

    expect(await screen.findByText("Draft read interrupted.")).toBeVisible();
    expect(draftParam()).toBe(GAME_1);
  });

  it("restores one from an archived link and stays on Welcome", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([
      withoutStudioDraft(GAME_3, "Old Archive", {
        archivedAt: 1_700_000_500,
      }),
    ]);
    window.history.replaceState(null, "", `/?studio-draft=${GAME_3}`);
    renderHost();

    const card = await screen.findByRole("region", {
      name: "Archived saved game",
    });
    expect(within(card).getByText("No Studio draft")).toBeVisible();
    expect(card).toHaveTextContent(
      "This saved game is archived and has no Studio draft, so it can't be opened. You can restore it, duplicate it or delete it permanently.",
    );
    expect(
      within(card).queryByRole("button", { name: "Restore & Open" }),
    ).toBeNull();

    await user.click(within(card).getByRole("button", { name: "Restore" }));

    expect(
      await screen.findByText("Restored “Old Archive” to Active."),
    ).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Archived saved game" }),
    ).toBeNull();
    expect(
      await screen.findByRole("button", { name: /^Active\s*1$/u }),
    ).toBeVisible();
    expect(draftParam()).toBeNull();
    expect(server.games.get(GAME_3)?.archivedAt).toBeNull();
  });

  it("duplicates one from an archived link and stays on Welcome", async () => {
    const user = userEvent.setup();
    createMockGamesServer([
      withoutStudioDraft(GAME_3, "Old Archive", {
        archivedAt: 1_700_000_500,
      }),
    ]);
    window.history.replaceState(null, "", `/?studio-draft=${GAME_3}`);
    renderHost();

    const card = await screen.findByRole("region", {
      name: "Archived saved game",
    });
    await user.click(within(card).getByRole("button", { name: "Duplicate" }));

    expect(
      await screen.findByText("Duplicated “Old Archive (Copy)”."),
    ).toBeVisible();
    const active = await screen.findByRole("table", {
      name: "Active saved games",
    });
    expect(within(active).getByText("Old Archive (Copy)")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Your games" })).toBeVisible();
  });
});

describe("a tour that is still loading when a saved game opens", () => {
  beforeAll(loadOnDemandCode, 60_000);
  type User = ReturnType<typeof userEvent.setup>;
  const REVISION = "66666666-6666-4666-8666-666666666666";
  const click = (user: User, name: string | RegExp) =>
    user.click(screen.getByRole("button", { name }));
  const rowAction = async (user: User, tab: RegExp, name: string) => {
    await user.click(await screen.findByRole("button", { name: tab }));
    if (tab.source.startsWith("^Archived")) {
      await user.click(
        await screen.findByRole("button", { name: "Actions for Old" }),
      );
    }
    return screen.findByRole("button", { name });
  };
  const importDraft = async (user: User) => {
    await user.click(screen.getByText("Personal library"));
    await user.click(screen.getByText("Import definition or table"));
    fireEvent.change(screen.getByLabelText("Import text"), {
      target: { value: linesAuthoringJson(orchardLines) },
    });
    await click(user, "Preview import");
    return screen.findByRole("button", { name: "Create imported draft" });
  };
  const draftMenu = (user: User) => click(user, "Alpha");

  const fromWelcome: [string, string, (user: User) => Promise<HTMLElement>][] =
    [
      ["Open", "/", (user) => rowAction(user, /^Active/u, "Open Alpha")],
      [
        "Restore & Open",
        "/",
        (user) => rowAction(user, /^Archived/u, "Restore and open Old"),
      ],
      [
        "Duplicate & Open",
        "/",
        (user) => rowAction(user, /^Archived/u, "Duplicate and open Old"),
      ],
      [
        "Restore & Open on an archived link",
        `/?studio-draft=${GAME_3}`,
        () => screen.findByRole("button", { name: "Restore & Open" }),
      ],
      [
        "Duplicate on an archived link",
        `/?studio-draft=${GAME_3}`,
        () => screen.findByRole("button", { name: "Duplicate" }),
      ],
      [
        "Copy to your games",
        `/?studio-share=${GAME_1}&revision=${REVISION}`,
        () => screen.findByRole("button", { name: "Copy to your games" }),
      ],
      ["Create imported draft", "/", importDraft],
    ];
  const fromGame: [string, (user: User) => Promise<HTMLElement>][] = [
    [
      "Duplicate",
      async (user) => {
        await draftMenu(user);
        return screen.findByRole("button", { name: "Duplicate" });
      },
    ],
    [
      "Fork revision",
      async (user) => {
        await draftMenu(user);
        await click(user, "Saved history");
        await user.click(await screen.findByRole("tab", { name: "Revisions" }));
        await user.click(
          await screen.findByRole("button", { name: /Version/u }),
        );
        return screen.findByRole("button", { name: "Fork revision" });
      },
    ],
    [
      "Create imported draft",
      async (user) => {
        await draftMenu(user);
        return importDraft(user);
      },
    ],
  ];

  /** The tour waits for Optimize, which the test delivers by hand. */
  function setup(url: string, { holding = false } = {}) {
    window.history.replaceState(null, "", url);
    const user = userEvent.setup();
    const server = createMockGamesServer([
      makeGame(GAME_1, "Alpha"),
      makeGame(GAME_3, "Old", { archivedAt: 1_700_000_500 }),
    ]);
    let held: ApiOp | undefined;
    const answer = deferred<undefined>();
    server.setIntercept((op) => {
      if (holding && op.type !== "list" && op.type !== "listStudioTemplates") {
        held ??= op;
        return answer.promise;
      }
      if (op.type === "revision")
        return Response.json({
          gameId: op.gameId,
          revisionId: REVISION,
          name: "Shared",
          shared: true,
          definition: linesAuthoringJson(orchardLines),
          editor: encodeEditor(orchardLines),
        });
      if (op.type === "revisions")
        return Response.json({
          revisions: [
            {
              revisionId: REVISION,
              gameId: op.gameId,
              name: "First",
              draftVersion: 1,
              shareVersion: 0,
              shared: true,
            },
          ],
          next: null,
        });
      return undefined;
    });
    const optimize = deferred<typeof FitView>();
    render(
      <StudioHost
        registry={{
          ...studioRegistry,
          editors: {
            ...studioRegistry.editors,
            optimize: {
              ...studioRegistry.editors.optimize!,
              View: onDemand(() => optimize.promise),
            },
          },
        }}
        viewer={OWNER}
        persistence={createPreviewPersistence(OWNER, () => null)}
      />,
    );
    const loadTour = () =>
      act(async () => {
        optimize.settle(FitView);
        await new Promise((resolve) => window.setTimeout(resolve));
      });
    return {
      user,
      loadTour,
      hold: () => {
        holding = true;
      },
      held: () => held,
      answer,
    };
  }
  const tourIsLoading = () => screen.queryByText("Loading the tour…") !== null;
  const tourIsOpen = () =>
    document.querySelector("[data-tour-sandbox]") !== null;

  it.each(fromWelcome)(
    "is canceled as soon as the member selects %s",
    async (_name, url, find) => {
      const { user, loadTour, hold, held } = setup(url);
      await click(user, "Start live tour");
      const control = await find(user);
      expect(tourIsLoading()).toBe(true);
      hold();
      await user.click(control);
      // The server hasn't answered yet, and the tour's files arrive first.
      await waitFor(() => expect(held()).toBeDefined());
      await loadTour();
      expect(tourIsOpen()).toBe(false);
      expect(tourIsLoading()).toBe(false);
    },
  );

  it.each(fromGame)(
    "is canceled as soon as the member selects %s in an open game",
    async (_name, find) => {
      const { user, loadTour, hold, held } = setup(`/?studio-draft=${GAME_1}`);
      await user.click(await screen.findByRole("button", { name: "Tour" }));
      await user.click(
        within(screen.getByRole("dialog", { name: "Tour" })).getByRole(
          "button",
          { name: /^Start live tour/u },
        ),
      );
      const control = await find(user);
      expect(tourIsLoading()).toBe(true);
      hold();
      await user.click(control);
      await waitFor(() => expect(held()).toBeDefined());
      await loadTour();
      expect(tourIsOpen()).toBe(false);
      expect(tourIsLoading()).toBe(false);
    },
  );

  it("isn't replaced by a linked game that arrives after it", async () => {
    const { user, loadTour, held, answer } = setup(`/?studio-draft=${GAME_1}`, {
      holding: true,
    });
    await waitFor(() => expect(held()).toBeDefined());
    await click(user, "Start live tour");
    await loadTour();
    expect(tourIsOpen()).toBe(true);
    await act(async () => {
      answer.settle(undefined);
      await new Promise((resolve) => window.setTimeout(resolve));
    });
    expect(tourIsOpen()).toBe(true);

    await user.click(screen.getAllByRole("button", { name: "End tour" })[0]!);
    expect(await screen.findByRole("button", { name: "Tour" })).toBeVisible();
    expect(tourIsOpen()).toBe(false);
  });

  it("keeps loading when the member only restores a game", async () => {
    const { user } = setup("/");
    await click(user, "Start live tour");
    const restore = await rowAction(user, /^Archived/u, "Restore Old");
    await user.click(restore);
    expect(await screen.findByText(/^Restored/u)).toBeVisible();
    expect(tourIsLoading()).toBe(true);
  });
});

describe("SavedHistory in-draft lifecycle and cross-tab recovery", () => {
  it("keeps the Export save action and the shortcut wired to the same draft", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([]);
    const draft = createStudioDraft(
      decodeLinesDraft(orchardLines),
      decodeLinesDraft,
      "base",
    );
    const persistence = createPreviewPersistence(OWNER, () => null);
    const registry: StudioRegistry<LinesDraft> = {
      ...studioRegistry,
      editors: {
        export: {
          requires: [],
          View: ({ draftSave }) =>
            draftSave && (
              <button
                type="button"
                disabled={draftSave.disabled}
                onClick={() => void draftSave.save()}
              >
                Save from Readiness
              </button>
            ),
        },
      },
    };
    function Workspace() {
      const [saved, setSaved] =
        useState<PreviewHistoryProps<LinesDraft>["saved"]>();
      const source = studioRegistry.sources[1]!;
      return (
        <StudioShell
          available={["export"]}
          registry={registry}
          draft={draft}
          source={source}
          stage="export"
          visible
          saved={saved !== undefined}
          onStage={vi.fn()}
          savedHistory={
            <persistence.History
              draft={draft}
              saved={saved}
              name={source.name}
              onOpening={onOpening}
              open={vi.fn()}
              close={vi.fn()}
              attach={setSaved}
              retitle={() => {}}
            />
          }
        />
      );
    }
    render(<Workspace />);
    const exportSave = screen.getByRole("button", {
      name: "Save from Readiness",
    });
    const saveCount = () =>
      server.operations.filter((op) => op.type === "saveVersionedDraft").length;

    act(() => draft.setPending(true, "export"));
    expect(exportSave).toBeDisabled();
    await user.keyboard("{Control>}s{/Control}");
    expect(saveCount()).toBe(0);

    act(() => draft.setPending(false));
    await user.click(exportSave);
    await waitFor(() => expect(exportSave).not.toBeInTheDocument());
    expect(saveCount()).toBe(1);
    expect(server.games.size).toBe(1);

    act(() =>
      draft.edit("Rename symbol", (value) => ({
        ...value,
        symbols: value.symbols.map((symbol, index) =>
          index === 0 ? { ...symbol, name: "Saved jewel" } : symbol,
        ),
      })),
    );
    expect(
      screen.getByRole("button", { name: "Save from Readiness" }),
    ).toBeEnabled();
    const jump = screen.getByRole("button", { name: "Jump to" });
    await user.click(jump);
    await user.keyboard("{Control>}s{/Control}");
    expect(saveCount()).toBe(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(jump).toHaveFocus());
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(draft.dirty.get()).toBe(false));
    expect(saveCount()).toBe(2);
    expect(server.games.size).toBe(1);
    expect(server.games.get(GAME_NEW)?.editor).toContain("Saved jewel");
    expect(
      screen.queryByRole("button", { name: "Save from Readiness" }),
    ).toBeNull();
  });

  function renderHistory(
    initialDraft = orchardLines,
    runs = createDraftRuns(),
  ) {
    const draft = createStudioDraft(
      decodeLinesDraft(initialDraft),
      decodeLinesDraft,
      "base",
    );
    const persistence = createPreviewPersistence(OWNER, () => null);
    const attach = vi.fn();
    const open = vi.fn();
    const close = vi.fn();
    function Host() {
      const [saved, setSaved] = useState({
        id: GAME_1,
        title: "My Slot",
        version: 1,
        value: draft.revision.get().value,
      });
      return (
        <DraftRunsProvider value={runs}>
          <div className="studio-preview">
            <persistence.History
              draft={draft}
              saved={saved}
              name={saved.title}
              attach={(next) => {
                attach(next);
                setSaved(next);
              }}
              retitle={(_, title) => setSaved((now) => ({ ...now, title }))}
              onOpening={onOpening}
              open={open}
              close={close}
            />
            <DraftHistorySlot />
          </div>
        </DraftRunsProvider>
      );
    }
    const view = render(<Host />);
    return { draft, attach, open, close, view };
  }

  it("retries the exact lost draft save without duplicating or losing edits", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    let receipt: Response | undefined;
    server.setIntercept((op) => {
      if (op.type !== "saveVersionedDraft") return;
      if (receipt) return receipt;
      receipt = server.handleOperation(op);
      throw new TypeError("Lost save response");
    });
    const { draft, attach } = renderHistory();
    draft.edit("Unsaved work", (value) => ({
      ...value,
      symbols: value.symbols.map((symbol, i) =>
        i === 0 ? { ...symbol, name: "Saved Gem" } : symbol,
      ),
    }));
    await user.click(screen.getByText("Save draft"));
    expect(await screen.findByText("Lost save response")).toBeVisible();
    expect(draft.dirty.get()).toBe(true);
    await user.click(screen.getByText("Retry save"));
    await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    const saves = server.operations.filter(
      (op) => op.type === "saveVersionedDraft",
    );
    expect(saves[0]?.operationId).toEqual(expect.any(String));
    expect(saves).toEqual([saves[0], saves[0]]);
    expect(server.games.size).toBe(1);
    expect(server.games.get(GAME_1)).toMatchObject({
      draftVersion: 2,
      editor: encodeEditor(draft.revision.get().value),
    });
    expect(server.games.get(GAME_1)?.editor).toContain("Saved Gem");
    expect(draft.dirty.get()).toBe(false);
  });

  describe("the Share dialog", () => {
    beforeAll(async () => {
      await shareDialog.load();
    }, 60_000);

    const changed =
      "This game changed in another tab. Check the version and who can open it, then try again.";

    function failure(code: string, status = 409) {
      return Response.json(
        { error: { code, message: "Request rejected", path: null } },
        { status },
      );
    }

    type Row = Record<string, unknown> & {
      revisionId: string;
      name: string;
      draftVersion: number;
      shared: boolean;
      showOwner: boolean;
      shareVersion: number;
    };

    function setup({
      visibility = "private",
      rows = [],
      legacy = false,
      saved: startSaved = true,
      archived = false,
    }: {
      visibility?: GameRecord["visibility"];
      rows?: Partial<Row>[];
      legacy?: boolean;
      saved?: boolean;
      archived?: boolean;
    } = {}) {
      const user = userEvent.setup();
      const server = createMockGamesServer(
        startSaved
          ? [
              makeGame(GAME_1, "My Slot", {
                visibility,
                contentRevision: 7,
                ...(archived && { archivedAt: 1_700_000_500 }),
              }),
            ]
          : [],
      );
      const revisions: Row[] = rows.map((row, index) => ({
        gameId: GAME_1,
        revisionId: `${index}2222222-2222-4222-8222-222222222222`,
        name: "Baseline",
        draftVersion: 1,
        createdAt: 1_700_000_000,
        shared: false,
        showOwner: false,
        shareVersion: 0,
        ...row,
      }));
      const receipts = new Map<string, unknown>();
      const once = (op: ApiOp, work: () => unknown) => {
        const id = String(op.operationId);
        if (!receipts.has(id)) receipts.set(id, work());
        return Response.json(receipts.get(id));
      };
      function respond(op: ApiOp): Response {
        const game = server.games.get(String(op.gameId));
        switch (op.type) {
          case "runs":
            return Response.json({
              gameId: op.gameId,
              revision: game?.contentRevision,
              runs: legacy ? [{ runId: GAME_3 }] : [],
              nextOrdinal: null,
            });
          case "revisions":
            return Response.json({
              revisions: revisions.map((row) => ({
                ...row,
                gameId: op.gameId,
              })),
              next: null,
            });
          case "nameRevision":
            return once(op, () => {
              const row: Row = {
                gameId: op.gameId,
                revisionId: `a${revisions.length}222222-2222-4222-8222-222222222222`,
                name: String(op.name),
                draftVersion: Number(op.expectedDraftVersion),
                createdAt: 1_700_000_000,
                shared: false,
                showOwner: false,
                shareVersion: 0,
              };
              revisions.unshift(row);
              return { ...row };
            });
          case "setVisibility":
            if (
              !receipts.has(String(op.operationId)) &&
              op.expectedVisibilityRevision !== game!.visibilityRevision
            )
              return failure("game_audience_changed");
            return once(op, () => {
              game!.visibility =
                op.visibility === "public" ? "public" : "private";
              game!.visibilityRevision++;
              for (const row of revisions) row.shared = row.showOwner = false;
              return toOwnerEntry(game!);
            });
          case "setRevisionSharing": {
            const row = revisions.find(
              ({ revisionId }) => revisionId === op.revisionId,
            )!;
            return once(op, () => {
              row.shared = op.shared === true;
              row.showOwner = op.showOwner === true;
              row.shareVersion++;
              return { ...row };
            });
          }
          default:
            return server.handleOperation(op);
        }
      }
      server.setIntercept(respond);

      const draft = createStudioDraft(
        decodeLinesDraft(orchardLines),
        decodeLinesDraft,
        "base",
      );
      const persistence = createPreviewPersistence(OWNER, () => null);
      const source = studioRegistry.sources[1]!;
      const close = vi.fn();
      function Workspace() {
        const [saved, setSaved] = useState<
          PreviewHistoryProps<LinesDraft>["saved"]
        >(
          startSaved
            ? {
                id: GAME_1,
                title: "My Slot",
                version: 1,
                value: draft.revision.get().value,
              }
            : undefined,
        );
        return (
          <StudioShell
            available={["export"]}
            registry={{
              ...studioRegistry,
              editors: { export: { requires: [], View: () => null } },
            }}
            draft={draft}
            source={source}
            stage="export"
            visible
            saved={saved !== undefined}
            onStage={vi.fn()}
            savedHistory={
              <persistence.History
                draft={draft}
                saved={saved}
                name={source.name}
                onOpening={onOpening}
                open={vi.fn()}
                close={close}
                attach={setSaved}
                retitle={() => {}}
              />
            }
          />
        );
      }
      render(<Workspace />);
      const dialog = () => screen.findByRole("dialog");
      const click = async (name: string) =>
        user.click(await within(await dialog()).findByRole("button", { name }));
      const open = async () => {
        await user.click(screen.getByRole("button", { name: "Share" }));
        return dialog();
      };
      const lose = (type: string, land = true) =>
        server.setIntercept((op) => {
          if (op.type !== type) return respond(op);
          if (land) respond(op);
          throw new TypeError("Lost response");
        });
      const edit = () =>
        act(() =>
          draft.edit("Rename symbol", (value) => ({
            ...value,
            symbols: value.symbols.map((symbol, index) =>
              index === 0 ? { ...symbol, name: "Shared jewel" } : symbol,
            ),
          })),
        );
      return {
        user,
        server,
        respond,
        revisions,
        draft,
        open,
        click,
        lose,
        edit,
        restore: () => server.setIntercept(respond),
        game: () => server.games.get(GAME_1)!,
        requests: (type: string) =>
          server.operations.filter((op) => op.type === type),
        titled: (name: string) => screen.findByRole("dialog", { name }),
      };
    }

    it("says what the link gives before writing, and Cancel changes nothing", async () => {
      const { open, click, server, user } = setup({
        legacy: true,
        rows: [{ name: "v1", draftVersion: 0 }],
      });
      const dialog = await open();
      expect(
        await within(dialog).findByRole("textbox", { name: "Revision name" }),
      ).toHaveValue("v2");
      const facts = within(dialog).getByRole("list", {
        name: "What the link gives",
      });
      expect(facts).toHaveTextContent(
        /Any signed-in member with the link. Sharing makes the game public/u,
      );
      expect(facts).toHaveTextContent(/design and artwork.*Not your results/u);
      expect(facts).toHaveTextContent(`your username, ${OWNER}.`);
      expect(facts).toHaveTextContent(/results from the original Studio/u);
      expect(within(dialog).queryByText("This game is public")).toBeNull();
      await user.clear(within(dialog).getByLabelText("Revision name"));
      expect(
        within(dialog).getByRole("button", { name: "Share" }),
      ).toBeDisabled();
      await click("Cancel");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("button", { name: "Share" })).toHaveFocus();
      expect(server.operations.every((op) => !op.operationId)).toBe(true);
    });

    it("saves, names, publishes and shares in order, then shows a link", async () => {
      const { open, click, edit, server, titled, game } = setup();
      edit();
      await open();
      await click("Save and share");
      const dialog = await titled("“v1” is shared");
      const link =
        within(dialog).getByLabelText<HTMLInputElement>("Share link");
      expect(link.value).toMatch(
        new RegExp(`studio-share=${GAME_1}&revision=a0222222`, "u"),
      );
      const writes = server.operations.filter((op) => op.operationId);
      expect(writes.map((op) => op.type)).toEqual([
        "saveVersionedDraft",
        "nameRevision",
        "setVisibility",
        "setRevisionSharing",
      ]);
      expect(writes[1]).toMatchObject({ expectedDraftVersion: 2, name: "v1" });
      expect(writes[3]).toMatchObject({ shared: true, showOwner: true });
      expect(game().editor).toContain("Shared jewel");
      await click("Done");
      await open();
      await titled("“v1” is shared");
      expect(server.operations.filter((op) => op.operationId)).toHaveLength(4);
    });

    it.each(["nameRevision", "setVisibility", "setRevisionSharing"])(
      "repeats a lost %s after closing and reopening, with one revision",
      async (type) => {
        const { open, click, lose, restore, requests, revisions, titled } =
          setup();
        lose(type);
        await open();
        await click("Share");
        const failed = await titled("“v1” isn’t shared yet");
        expect(within(failed).getByRole("alert")).toHaveTextContent(
          /^Studio could not confirm/u,
        );
        const published = type !== "nameRevision";
        expect(
          within(failed).queryByRole("button", { name: "Make private" }) !==
            null,
        ).toBe(published);
        await click("Close");
        restore();
        await open();
        if (type === "setRevisionSharing") {
          // The server already has the share, so there is nothing to finish.
          await titled("“v1” is shared");
        } else {
          const resumed = await titled("“v1” isn’t shared yet");
          expect(resumed).toHaveTextContent(/Try again to finish with “v1”/u);
          await click("Try again");
          await titled("“v1” is shared");
          const [first, second] = requests(type);
          expect(second).toEqual(first);
        }
        expect(revisions).toHaveLength(1);
        expect(requests("nameRevision").length).toBeLessThanOrEqual(2);
      },
    );

    it("keeps finished steps after a failure and retries in place", async () => {
      const { open, click, lose, restore, requests, titled } = setup();
      lose("setRevisionSharing", false);
      await open();
      await click("Share");
      const failed = await titled("“v1” isn’t shared yet");
      expect(
        within(failed)
          .getAllByRole("listitem")
          .map((item) => item.textContent),
      ).toEqual(["Revision “v1” named", "Game made public", "Share the link"]);
      expect(failed).toHaveTextContent(/The game is already public\./u);
      restore();
      await click("Try again");
      await titled("“v1” is shared");
      expect(requests("nameRevision")).toHaveLength(1);
      expect(requests("setVisibility")).toHaveLength(1);
      const [first, second] = requests("setRevisionSharing");
      expect(second).toEqual(first);
    });

    it("offers a retry after a failed save and does not name anything", async () => {
      const { open, click, edit, lose, restore, requests, titled } = setup();
      lose("saveVersionedDraft", false);
      edit();
      await open();
      await click("Save and share");
      const failed = await titled("“v1” isn’t shared yet");
      expect(within(failed).getByRole("alert")).toHaveTextContent(
        "Studio could not save your edits.",
      );
      expect(requests("nameRevision")).toHaveLength(0);
      restore();
      await click("Try again");
      await titled("“v1” is shared");
    });

    it("returns to the form with the reason after a definite rejection", async () => {
      const { open, click, server, respond, user, titled } = setup();
      server.setIntercept((op) =>
        op.type === "nameRevision"
          ? failure("workspace_limit", 422)
          : respond(op),
      );
      const dialog = await open();
      const name = await within(dialog).findByLabelText("Revision name");
      await user.clear(name);
      await user.type(name, "Winter");
      await click("Share");
      const form = await titled("Share “My Slot”");
      expect(await within(form).findByRole("alert")).toHaveTextContent(
        "Request rejected",
      );
      expect(within(form).getByLabelText("Revision name")).toHaveValue(
        "Winter",
      );
      expect(
        within(form).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
    });

    it("reloads and asks again after a conflict", async () => {
      const { open, click, game, requests, titled } = setup();
      const dialog = await open();
      await within(dialog).findByLabelText("Revision name");
      // Another tab published the game after this form was read.
      game().visibility = "public";
      game().visibilityRevision++;
      await click("Share");
      const form = await titled("Share “My Slot”");
      expect(await within(form).findByRole("alert")).toHaveTextContent(changed);
      expect(within(form).getByText("This game is public")).toBeVisible();
      expect(
        within(form).getByText("Same as your current version"),
      ).toBeVisible();
      expect(requests("setRevisionSharing")).toHaveLength(0);
      await click("Share");
      await titled("“v1” is shared");
      expect(requests("nameRevision")).toHaveLength(1);
    });

    it("opens on the matching revision, and lists earlier ones that are shared", async () => {
      const { open, user, requests, click, titled } = setup({
        visibility: "public",
        rows: [
          { name: "Now", draftVersion: 1 },
          { name: "Old", draftVersion: 0, shared: true, showOwner: true },
        ],
      });
      const dialog = await open();
      expect(
        await within(dialog).findByText("Same as your current version"),
      ).toBeVisible();
      expect(within(dialog).queryByLabelText("Revision name")).toBeNull();
      expect(within(dialog).getByText("This game is public")).toBeVisible();
      await user.click(
        within(dialog).getByRole("radio", { name: "An earlier revision" }),
      );
      expect(
        within(dialog).getByLabelText("Earlier revision"),
      ).toHaveTextContent(/^Old · .+ · Shared$/u);
      await click("Share");
      await titled("“Old” is shared");
      await click("Choose version");
      await click("Share");
      await titled("“Now” is shared");
      expect(requests("nameRevision")).toHaveLength(0);
      expect(requests("setVisibility")).toHaveLength(0);
      expect(requests("setRevisionSharing")).toHaveLength(1);
    });

    it("discloses names on an earlier share only when asked", async () => {
      const { open, click, requests, titled } = setup({
        visibility: "public",
        rows: [{ name: "Old", shared: true, shareVersion: 3 }],
      });
      await open();
      const dialog = await titled("“Old” is shared");
      expect(dialog).toHaveTextContent(
        "Show the game’s name and your username",
      );
      expect(requests("setRevisionSharing")).toHaveLength(0);
      await click("Show names");
      await waitFor(() =>
        expect(
          screen.queryByText("Show the game’s name and your username"),
        ).toBeNull(),
      );
      await titled("“Old” is shared");
      expect(requests("setRevisionSharing")).toEqual([
        expect.objectContaining({
          expectedShareVersion: 3,
          shared: true,
          showOwner: true,
        }),
      ]);
    });

    it("stops sharing without making the game private, then makes it private", async () => {
      const { open, click, requests, titled, game } = setup({
        visibility: "public",
        rows: [{ name: "Old", shared: true, showOwner: true, shareVersion: 1 }],
      });
      await open();
      await titled("“Old” is shared");
      await click("Stop sharing");
      const form = await titled("Share “My Slot”");
      expect(
        await within(form).findByText("This game is public"),
      ).toBeVisible();
      expect(requests("setRevisionSharing")[0]).toMatchObject({
        shared: false,
      });
      expect(requests("setRevisionSharing")[0]).not.toHaveProperty("showOwner");
      expect(game().visibility).toBe("public");
      await click("Make private");
      await titled("Make “My Slot” private?");
      await click("Cancel");
      await click("Make private");
      await click("Make private");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(game().visibility).toBe("private");
    });

    it("does not call a game private when a repeated request is out of date", async () => {
      const { open, click, lose, restore, requests, titled, game } = setup({
        visibility: "public",
      });
      await open();
      await click("Make private");
      const confirm = await titled("Make “My Slot” private?");
      lose("setVisibility");
      await click("Make private");
      expect(await within(confirm).findByRole("alert")).toHaveTextContent(
        /could not confirm that the game is private/u,
      );
      expect(game().visibility).toBe("private");
      // Another tab makes it public again before the lost request is repeated.
      game().visibility = "public";
      game().visibilityRevision++;
      restore();
      await click("Make private");
      const form = await titled("Share “My Slot”");
      expect(await within(form).findByRole("alert")).toHaveTextContent(
        /changed in another tab/u,
      );
      expect(within(form).getByText("This game is public")).toBeVisible();
      await click("Make private");
      await titled("Make “My Slot” private?");
      await click("Make private");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(game().visibility).toBe("private");
      const [first, second, third] = requests("setVisibility");
      expect(second).toEqual(first);
      expect(third!.operationId).not.toBe(first!.operationId);
    });

    it("uses a new request when who can open the game was unknown and changed", async () => {
      const { open, click, server, respond, requests, titled, game } = setup();
      let reads = true;
      let land = true;
      server.setIntercept((op) => {
        if (op.type === "setVisibility") {
          if (land) respond(op);
          throw new TypeError("Lost response");
        }
        if (op.type === "runs" && !reads) throw new TypeError("Offline");
        return respond(op);
      });
      await open();
      await screen.findByLabelText("Revision name");
      reads = false;
      await click("Share");
      const failed = await titled("“v1” isn’t shared yet");
      expect(failed).toHaveTextContent(/may already be public/u);
      reads = true;
      land = false;
      await click("Make private");
      await titled("Make “My Slot” private?");
      await click("Make private");
      await waitFor(() => expect(requests("setVisibility")).toHaveLength(2));
      await within(await titled("Make “My Slot” private?")).findByRole("alert");
      game().visibilityRevision += 2;
      server.setIntercept(respond);
      await click("Make private");
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(game().visibility).toBe("private");
      const [, second, third] = requests("setVisibility");
      expect(third!.operationId).not.toBe(second!.operationId);
    });

    it("keeps the reason a share stopped after Make private is cancelled", async () => {
      const { open, click, lose, titled } = setup();
      lose("setRevisionSharing", false);
      await open();
      await click("Share");
      await titled("“v1” isn’t shared yet");
      await click("Make private");
      await titled("Make “My Slot” private?");
      await click("Cancel");
      expect(
        within(await titled("“v1” isn’t shared yet")).getByRole("alert"),
      ).toHaveTextContent(/^Studio could not confirm the link\./u);
    });

    it("gives each choice and its field a label of their own", async () => {
      const { open } = setup({ rows: [{ name: "Old", draftVersion: 0 }] });
      const dialog = await open();
      await within(dialog).findByLabelText("Revision name");
      await userEvent.click(within(dialog).getByText("An earlier revision"));
      expect(within(dialog).getByLabelText("Earlier revision")).toBeVisible();
      for (const label of dialog.querySelectorAll("label"))
        expect(label.querySelectorAll("input, select")).toHaveLength(1);
    });

    it("selects the link when copying is blocked", async () => {
      const { open, click, user } = setup({
        visibility: "public",
        rows: [{ shared: true, showOwner: true }],
      });
      const writeText = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockRejectedValueOnce(new Error("blocked"))
        .mockRejectedValueOnce(new Error("blocked"));
      const dialog = await open();
      await click("Copy link");
      expect(
        await within(dialog).findByText(/browser blocked copying/u),
      ).toBeVisible();
      const link =
        within(dialog).getByLabelText<HTMLInputElement>("Share link");
      expect(link).toHaveFocus();
      expect(link.selectionEnd).toBe(link.value.length);
      link.setSelectionRange(0, 0);
      await click("Copy link");
      await waitFor(() => expect(link).toHaveFocus());
      expect(link.selectionEnd).toBe(link.value.length);
      writeText.mockResolvedValueOnce(undefined);
      await user.click(
        within(dialog).getByRole("button", { name: "Copy link" }),
      );
      expect(writeText).toHaveBeenLastCalledWith(link.value);
      expect(
        within(dialog).getByRole("button", { name: "Copied" }),
      ).toBeVisible();
    });

    it("reports an ended session and keeps the share to finish", async () => {
      const { open, click, server, respond, titled } = setup();
      const expired = vi.fn();
      const stop = onUnauthenticated(expired);
      server.setIntercept((op) =>
        op.type === "setRevisionSharing"
          ? failure("unauthenticated", 401)
          : respond(op),
      );
      await open();
      await click("Share");
      await titled("“v1” isn’t shared yet");
      expect(expired).toHaveBeenCalled();
      stop();
    });

    it("offers a retry when the game can't be read", async () => {
      const { open, click, lose, restore } = setup();
      lose("revisions", false);
      const dialog = await open();
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(
        /could not read this game/u,
      );
      restore();
      await click("Try again");
      expect(
        await within(dialog).findByLabelText("Revision name"),
      ).toBeVisible();
    });

    it("explains a never-saved game, then opens the form once saved", async () => {
      const { open, click, titled } = setup({ saved: false });
      await open();
      await titled("Save this game to share it");
      await click("Save game");
      expect(await screen.findByLabelText("Revision name")).toHaveValue("v1");
    });

    it("explains a pending edit and leaves for it", async () => {
      const { open, click, draft, titled } = setup();
      act(() => draft.setPending(true, "export"));
      await open();
      await titled("Finish your edit to share");
      await click("Review edit");
      await waitFor(() =>
        expect(
          screen.queryByRole("dialog", { name: "Finish your edit to share" }),
        ).toBeNull(),
      );
    });

    it("restores a game archived elsewhere, then opens the form", async () => {
      const { open, click, titled, game } = setup({ archived: true });
      await open();
      await titled("Restore this game to share it");
      await click("Restore game");
      expect(await screen.findByLabelText("Revision name")).toBeVisible();
      expect(game().archivedAt).toBeNull();
    });

    it("only closes for a deleted game", async () => {
      const { open, server, titled } = setup();
      server.games.delete(GAME_1);
      await open();
      const dialog = await titled("This game was deleted");
      expect(
        within(dialog)
          .getAllByRole("button")
          .map((button) => button.textContent),
      ).toEqual(["Close"]);
    });
  });

  it("disables Duplicate while dirty with inline hint, and prompts Save & archive vs Discard edits & archive", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    const { draft, close } = renderHistory();

    // Clean state: Duplicate is enabled
    const duplicateBtn = await screen.findByRole("button", {
      name: "Duplicate",
    });
    expect(duplicateBtn).toBeEnabled();

    // Make draft dirty
    draft.edit("Edit symbol", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Edited Gem" } : s,
      ),
    }));
    await waitFor(() => expect(duplicateBtn).toBeDisabled());
    expect(screen.getByText("Save changes before duplicating")).toBeVisible();

    // Archive while dirty prompts Save & archive or Discard edits & archive
    await user.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(/unsaved edits/i);
    await user.click(
      within(dialog).getByRole("button", { name: "Save & archive" }),
    );
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    const types = server.operations.map((op) => op.type);
    const saveIdx = types.indexOf("saveVersionedDraft");
    const archiveIdx = types.indexOf("setArchived");
    expect(saveIdx).toBeGreaterThan(-1);
    expect(archiveIdx).toBeGreaterThan(saveIdx);
  });

  it("recovers from cross-tab 409 game_archived via Restore and retry save or Save edits as new game without losing edits", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([
      makeGame(GAME_1, "My Slot", { archivedAt: 1_700_000_500 }),
    ]);
    const { draft, attach } = renderHistory();

    draft.edit("Unsaved work", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Preserved Gem" } : s,
      ),
    }));

    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const banner = await screen.findByRole("region", {
      name: "Archived draft recovery",
    });
    expect(banner).toHaveTextContent(/archived in another tab/i);
    expect(screen.getByRole("button", { name: "Save draft" })).toBeDisabled();

    // Option 1: Restore and retry save
    await user.click(
      within(banner).getByRole("button", { name: "Restore and retry save" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Archived draft recovery" }),
      ).not.toBeInTheDocument(),
    );
    expect(server.games.get(GAME_1)?.archivedAt).toBeNull();
    expect(attach).toHaveBeenCalledWith(
      expect.objectContaining({
        id: GAME_1,
        version: 2,
      }),
    );

    // Archive again in another tab, make another edit, and choose "Save edits as new game"
    server.games.get(GAME_1)!.archivedAt = 1_700_000_800;
    draft.edit("More edits", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Brand New Gem" } : s,
      ),
    }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const banner2 = await screen.findByRole("region", {
      name: "Archived draft recovery",
    });
    await user.click(
      within(banner2).getByRole("button", { name: "Save edits as new game" }),
    );
    await waitFor(() =>
      expect(attach).toHaveBeenCalledWith(
        expect.objectContaining({
          id: GAME_NEW,
          version: 1,
        }),
      ),
    );
    expect(server.games.get(GAME_NEW)?.editor).toContain("Brand New Gem");
  });

  it("lets go of the draft's linked runs when a save finds the game deleted", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    const id = "c".repeat(32);
    const runs = createDraftRuns();
    await runs.track(id, () => Promise.resolve());
    runs.claim(OWNER, GAME_1, () =>
      Promise.resolve(new Map([[id, "linked" as const]])),
    );
    const { draft } = renderHistory(undefined, runs);
    draft.edit("Unsaved work", (value) => ({
      ...value,
      symbols: value.symbols.map((symbol, i) =>
        i === 0 ? { ...symbol, name: "Late Gem" } : symbol,
      ),
    }));
    expect(runs.has(id)).toBe(true);
    server.games.delete(GAME_1);
    await user.click(screen.getByText("Save draft"));
    await screen.findByRole("region", { name: "Deleted draft recovery" });
    expect(runs.has(id)).toBe(false);
    expect(runs.deletedGame.get()).toBe(GAME_1);
  });

  it("recovers from cross-tab 404 game_not_found, omits dead sourceGameId from PersonalLibrary, and saves as new game or discards", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([]); // GAME_1 deleted elsewhere
    const { draft, attach } = renderHistory();

    const banner = await screen.findByRole("region", {
      name: "Deleted draft recovery",
    });
    expect(banner).toHaveTextContent(/deleted in another tab/i);

    // PersonalLibrary must omit the dead sourceGameId when saving a template
    await user.click(screen.getByText("Personal library"));
    await user.click(
      await screen.findByRole("button", { name: "Save draft as template" }),
    );
    await waitFor(() =>
      expect(
        server.operations.some((op) => op.type === "saveStudioTemplate"),
      ).toBe(true),
    );
    const templateOp = server.operations.find(
      (op) => op.type === "saveStudioTemplate",
    );
    expect(templateOp).not.toHaveProperty("sourceGameId");
    await user.click(screen.getByRole("button", { name: "Close" }));

    // Edit draft and choose "Save as new game"
    draft.edit("Surviving edit", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Recovered Gem" } : s,
      ),
    }));
    await user.click(
      within(banner).getByRole("button", { name: "Save as new game" }),
    );
    await waitFor(() =>
      expect(attach).toHaveBeenCalledWith(
        expect.objectContaining({
          id: GAME_NEW,
          version: 1,
        }),
      ),
    );
    expect(server.games.get(GAME_NEW)?.editor).toContain("Recovered Gem");
  });

  it("opens history in a dialog that returns focus, and names why a revision cannot be named", async () => {
    const user = userEvent.setup();
    createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    const { draft } = renderHistory();
    const row = screen.getByRole("button", { name: "Saved history" });
    await user.click(row);
    const dialog = screen.getByRole("dialog", { name: "Saved history" });
    expect(
      within(dialog).getByRole("tab", { name: "Draft steps" }),
    ).toHaveAttribute("aria-selected", "true");
    await user.click(within(dialog).getByRole("tab", { name: "Revisions" }));
    const name = within(dialog).getByLabelText("Revision name");
    expect(name).toHaveAccessibleDescription(
      "Names version 1, the last saved draft.",
    );
    act(() => {
      draft.edit("Unsaved", (value) => ({
        ...value,
        symbols: value.symbols.map((symbol, i) =>
          i === 0 ? { ...symbol, name: "Dirty Gem" } : symbol,
        ),
      }));
    });
    expect(name).toHaveAccessibleDescription("Save your changes first.");
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeEnabled();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(row).toHaveFocus();
    await user.click(row);
    expect(screen.getByRole("tab", { name: "Revisions" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByLabelText("Draft name")).toBeNull();
    expect(screen.queryByText("Open another Lines draft")).toBeNull();
  });

  const openRevisions = async (user: ReturnType<typeof userEvent.setup>) => {
    await user.click(screen.getByRole("button", { name: "Saved history" }));
    await user.click(await screen.findByRole("tab", { name: "Revisions" }));
    return screen.findByLabelText("Revision name");
  };

  it.each([
    ["game_archived", "Restore this game to name a revision."],
    ["game_revision_conflict", "Resolve the save conflict first."],
  ])("says why after %s that a revision cannot be named", async (code, why) => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    server.setIntercept((op) =>
      op.type === "nameRevision"
        ? Response.json(
            { error: { code, message: "Request rejected", path: null } },
            { status: 409 },
          )
        : undefined,
    );
    renderHistory();
    const name = await openRevisions(user);
    await user.type(name, "Baseline");
    await user.click(screen.getByRole("button", { name: "Name revision" }));
    await waitFor(() => expect(name).toHaveAccessibleDescription(why));
  });

  it("asks for a pending edit to be settled before naming a revision", async () => {
    const user = userEvent.setup();
    createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    const { draft } = renderHistory();
    const name = await openRevisions(user);
    act(() => draft.setPending(true, "export"));
    expect(name).toHaveAccessibleDescription(
      "Apply or discard the pending edit first.",
    );
  });

  it("keeps the library's styles around its dialog controls", async () => {
    const user = userEvent.setup();
    createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    renderHistory();
    await user.click(screen.getByRole("button", { name: "Personal library" }));
    const controls = await screen.findByRole("region", {
      name: "Library controls",
    });
    expect(controls.closest(".studio-library")).not.toBeNull();
  });

  it("stays open while a fork runs", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    server.setIntercept((op) => {
      if (op.type === "revisions")
        return Response.json({
          revisions: [
            {
              gameId: GAME_1,
              revisionId: "66666666-6666-4666-8666-666666666666",
              name: "Baseline",
              draftVersion: 1,
              shareVersion: 1,
              shared: false,
              showOwner: false,
            },
          ],
          next: null,
        });
      if (op.type === "revision") return new Promise<Response>(() => {});
      return undefined;
    });
    renderHistory();
    await openRevisions(user);
    await user.click(await screen.findByRole("button", { name: /^Baseline/u }));
    await user.click(screen.getByRole("button", { name: "Fork revision" }));
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Saved history" })).toBeVisible();
  });

  describe("artwork when saving edits as a new game", () => {
    const ART = "a".repeat(64);
    const LOGO = "b".repeat(64);
    const dressed = decodeLinesDraft({
      ...orchardLines,
      symbols: orchardLines.symbols.map((symbol, index) =>
        index === 0
          ? {
              ...symbol,
              artwork: {
                assetId: ART,
                mimeType: "image/png",
                width: 64,
                height: 64,
              },
            }
          : symbol,
      ),
      themeKit: { ...themePresets["obsidian-gold"], logoAssetId: LOGO },
    });

    function copyingAssets(available: readonly string[]) {
      let last = "";
      const uploads: string[] = [];
      const handler: AssetHandler = (method, gameId, assetId) => {
        if (method === "POST") {
          uploads.push(gameId);
          return Response.json({
            assetId: last,
            mimeType: "image/png",
            width: 64,
            height: 64,
            bytes: 3,
            url: `/api/games/${gameId}/assets/${last}`,
          });
        }
        last = assetId ?? "";
        if (gameId !== GAME_1 || !available.includes(last))
          return Response.json(
            {
              error: {
                code: "asset_not_found",
                message: "Artwork asset not found.",
                path: null,
              },
            },
            { status: 404 },
          );
        return new Response(new Uint8Array([1, 2, 3]), {
          headers: { "Content-Type": "image/png" },
        });
      };
      return { handler, uploads };
    }

    const savedEditor = (server: ReturnType<typeof createMockGamesServer>) =>
      decodeLinesDraft(
        decodeEditorJson(server.games.get(GAME_NEW)?.editor ?? ""),
      );

    async function openArchivedRecovery(
      user: ReturnType<typeof userEvent.setup>,
    ) {
      const server = createMockGamesServer([
        makeGame(GAME_1, "My Slot", { archivedAt: 1_700_000_500 }),
      ]);
      const history = renderHistory(dressed);
      history.draft.edit("Unsaved work", (value) => ({
        ...value,
        symbols: value.symbols.map((symbol, index) =>
          index === 1 ? { ...symbol, name: "Edited" } : symbol,
        ),
      }));
      await user.click(screen.getByRole("button", { name: "Save draft" }));
      const save = await screen.findByRole("button", {
        name: "Save edits as new game",
      });
      return { server, save, ...history };
    }

    it("copies artwork out of an archived game", async () => {
      const user = userEvent.setup();
      const { server, save, draft, attach } = await openArchivedRecovery(user);
      const { handler, uploads } = copyingAssets([ART, LOGO]);
      server.setAssets(handler);
      const edited = draft.revision.get();
      await user.click(save);
      await waitFor(() => expect(attach).toHaveBeenCalled());
      expect(uploads).toEqual([GAME_NEW, GAME_NEW]);
      expect([...extractDraftAssetIds(savedEditor(server))]).toEqual([
        ART,
        LOGO,
      ]);
      expect(savedEditor(server).symbols[1]?.name).toBe("Edited");
      expect(draft.revision.get()).toBe(edited);
      expect(draft.dirty.get()).toBe(false);
    });

    it("retries a temporary copy failure without dropping artwork", async () => {
      const user = userEvent.setup();
      const { server, save, attach } = await openArchivedRecovery(user);
      server.setAssets(() => new Response(null, { status: 503 }));
      await user.click(save);
      expect(
        await screen.findByText(/artwork service could not finish/iu),
      ).toBeVisible();
      expect(attach).not.toHaveBeenCalled();

      server.setAssets(copyingAssets([ART, LOGO]).handler);
      await user.click(save);
      await waitFor(() => expect(attach).toHaveBeenCalled());
      expect(
        server.operations.filter(({ type }) => type === "create"),
      ).toHaveLength(1);
      expect(extractDraftAssetIds(savedEditor(server)).size).toBe(2);
    });

    it("strips artwork that a deleted game took with it", async () => {
      const user = userEvent.setup();
      const server = createMockGamesServer([]);
      server.setAssets(copyingAssets([]).handler);
      const { draft, attach } = renderHistory(dressed);
      await user.click(
        await screen.findByRole("button", { name: "Save as new game" }),
      );
      await waitFor(() => expect(attach).toHaveBeenCalled());
      const saved = savedEditor(server);
      expect(extractDraftAssetIds(saved).size).toBe(0);
      expect(saved.themeKit).toEqual(themePresets["obsidian-gold"]);
      expect(draft.revision.get().value).toEqual(saved);
      expect(draft.dirty.get()).toBe(false);
      expect(
        screen.getByText(/without artwork that could not be copied/iu),
      ).toBeVisible();
    });
  });

  it("discards and returns to Welcome from cross-tab 404 game_not_found", async () => {
    const user = userEvent.setup();
    createMockGamesServer([]); // GAME_1 deleted elsewhere
    localStorage.setItem(
      `emotiona:studio:revision:${OWNER}:${GAME_1}`,
      "rev-1",
    );
    const { close } = renderHistory();

    const banner = await screen.findByRole("region", {
      name: "Deleted draft recovery",
    });
    await user.click(
      within(banner).getByRole("button", {
        name: "Discard and return to Studio home",
      }),
    );
    expect(close).toHaveBeenCalledTimes(1);
    expect(
      localStorage.getItem(`emotiona:studio:revision:${OWNER}:${GAME_1}`),
    ).toBeNull();
  });

  it("deletes permanently from Draft popover and clears localStorage draft keys", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    localStorage.setItem(
      `emotiona:studio:revision:${OWNER}:${GAME_1}`,
      "rev-1",
    );
    localStorage.setItem(
      `emotiona:studio-preview:${OWNER}:selection:${GAME_1}`,
      "symbol\nsym-1",
    );
    localStorage.setItem(
      unlinkedRunsKey(OWNER, GAME_1),
      JSON.stringify({ ["1".repeat(32)]: true }),
    );
    const { close } = renderHistory();

    await user.click(
      await screen.findByRole("button", { name: "Delete permanently" }),
    );
    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Delete permanently" }),
    );
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(server.games.has(GAME_1)).toBe(false);
    expect(
      localStorage.getItem(`emotiona:studio:revision:${OWNER}:${GAME_1}`),
    ).toBeNull();
    expect(
      localStorage.getItem(
        `emotiona:studio-preview:${OWNER}:selection:${GAME_1}`,
      ),
    ).toBeNull();
    expect(localStorage.getItem(unlinkedRunsKey(OWNER, GAME_1))).toBeNull();
    clearSavedDraftStorage(OWNER, GAME_1);
  });

  it("replaces stale failed saveRetry on Save & archive so latest edits are persisted before archiving", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    let failFirstSave = true;
    server.setIntercept((op) => {
      if (op.type === "saveVersionedDraft" && failFirstSave) {
        failFirstSave = false;
        return Response.json(
          {
            error: {
              code: "internal_error",
              message: "Temporary save failure.",
              path: null,
            },
          },
          { status: 500 },
        );
      }
      return undefined;
    });
    const { draft, close } = renderHistory();

    draft.edit("First edit", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Stale Gem" } : s,
      ),
    }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Temporary save failure/i,
    );

    // Edit again after failed save so saveRetry holds stale payload
    draft.edit("Second edit", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Latest Edit Gem" } : s,
      ),
    }));

    await user.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(
      within(dialog).getByRole("button", { name: "Save & archive" }),
    );
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(server.games.get(GAME_1)?.editor).toContain("Latest Edit Gem");
    expect(server.games.get(GAME_1)?.archivedAt).not.toBeNull();
  });

  it("pauses autosave while the dirty-archive prompt is open so Discard edits & archive never saves", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    const { draft, close } = renderHistory();

    draft.edit("Temporary edit", (value) => ({
      ...value,
      symbols: value.symbols.map((s, i) =>
        i === 0 ? { ...s, name: "Should Not Autosave" } : s,
      ),
    }));
    await user.click(screen.getByRole("button", { name: "Archive" }));
    const dialog = await screen.findByRole("alertdialog");

    // Wait longer than the 750ms autosave debounce while prompt is open
    await new Promise((resolve) => window.setTimeout(resolve, 900));
    expect(
      server.operations.some((op) => op.type === "saveVersionedDraft"),
    ).toBe(false);

    await user.click(
      within(dialog).getByRole("button", { name: "Discard edits & archive" }),
    );
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(
      server.operations.some((op) => op.type === "saveVersionedDraft"),
    ).toBe(false);
    expect(server.games.get(GAME_1)?.archivedAt).not.toBeNull();
  });

  describe("autosave recovery", () => {
    const realSetTimeout = globalThis.setTimeout;
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    let activeUnmount: (() => void) | undefined;

    const saveCount = (server: ReturnType<typeof createMockGamesServer>) =>
      server.operations.filter((op) => op.type === "saveVersionedDraft").length;

    const isSaveIdle = () => {
      const btn = screen.queryByRole("button", { name: "Delete permanently" });
      return btn !== null && !(btn as HTMLButtonElement).disabled;
    };

    async function settleWithFakeTimers(predicate: () => boolean) {
      for (let i = 0; i < 80; i += 1) {
        if (predicate()) return;
        await act(async () => {
          await new Promise((resolve) => realSetTimeout(resolve, 10));
        });
      }
      if (!predicate()) {
        throw new Error(
          "Timed out waiting for fake-timer autosave predicate to settle.",
        );
      }
    }

    async function awaitSaveSettled(
      server: ReturnType<typeof createMockGamesServer>,
      expectedCount: number,
    ) {
      await settleWithFakeTimers(
        () => saveCount(server) >= expectedCount && isSaveIdle(),
      );
    }

    const delayDigest = () =>
      vi
        .spyOn(crypto.subtle, "digest")
        .mockImplementation(async (algo, data) => {
          await new Promise((resolve) => realSetTimeout(resolve, 15));
          return realDigest(algo, data);
        });

    afterEach(() => {
      activeUnmount?.();
      activeUnmount = undefined;
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("recovers automatically after a transient failure with no further edits", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      let failFirst = true;
      server.setIntercept((op) => {
        if (op.type === "saveVersionedDraft" && failFirst) {
          failFirst = false;
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "502 Bad Gateway",
                path: null,
              },
            },
            { status: 502 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Recovered Gem" } : s,
          ),
        }));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 1);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);
      expect(draft.dirty.get()).toBe(true);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await awaitSaveSettled(server, 2);
      const saves = server.operations.filter(
        (op) => op.type === "saveVersionedDraft",
      );
      expect(saves).toHaveLength(2);
      expect(saves[1]?.operationId).toBe(saves[0]?.operationId);
      expect(draft.dirty.get()).toBe(false);
      expect(server.games.get(GAME_1)?.editor).toContain("Recovered Gem");
      expect(server.games.get(GAME_1)?.draftVersion).toBe(2);
    });

    it("recovers automatically after a transient failure followed by more edits", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      let failFirst = true;
      server.setIntercept((op) => {
        if (op.type === "saveVersionedDraft" && failFirst) {
          failFirst = false;
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "502 Bad Gateway",
                path: null,
              },
            },
            { status: 502 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "First Gem" } : s,
          ),
        }));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 1);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);

      act(() => {
        draft.edit("Edit 2", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Second Gem" } : s,
          ),
        }));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await awaitSaveSettled(server, 3);
      expect(draft.dirty.get()).toBe(false);
      expect(server.games.get(GAME_1)?.editor).toContain("Second Gem");
    });

    it("handles a lost save answer without duplicating, false-conflicting, or marking newer edits saved", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      const seenOps = new Map<string, number>();
      let loseFirstAnswer = true;
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        const opId = String(op.operationId);
        const cached = seenOps.get(opId);
        if (cached !== undefined) {
          return Response.json({
            gameId: String(op.gameId),
            draftVersion: cached,
          });
        }
        const item = server.games.get(String(op.gameId));
        if (item && Number(op.expectedDraftVersion) !== item.draftVersion) {
          return Response.json(
            {
              error: {
                code: "game_revision_conflict",
                message: "Version conflict.",
                path: null,
              },
            },
            { status: 409 },
          );
        }
        const res = server.handleOperation(op);
        if (item) seenOps.set(opId, item.draftVersion);
        if (loseFirstAnswer) {
          loseFirstAnswer = false;
          throw new TypeError("Lost save response");
        }
        return res;
      });

      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Gem One" } : s,
          ),
        }));
      });

      // 1st autosave succeeds on server (v2) but answer is lost
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await settleWithFakeTimers(
        () => server.games.get(GAME_1)?.draftVersion === 2 && isSaveIdle(),
      );
      expect(server.games.get(GAME_1)?.draftVersion).toBe(2);
      expect(draft.dirty.get()).toBe(true);

      // Newer edit arrives before retry
      act(() => {
        draft.edit("Edit 2", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Gem Two" } : s,
          ),
        }));
      });

      // Retry must replay op1 idempotently, then save Gem Two as v3
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_500);
      });
      await settleWithFakeTimers(
        () => saveCount(server) >= 3 && !draft.dirty.get() && isSaveIdle(),
      );
      expect(draft.dirty.get()).toBe(false);
      expect(server.games.get(GAME_1)?.draftVersion).toBe(3);
      expect(server.games.get(GAME_1)?.editor).toContain("Gem Two");
      const saves = server.operations.filter(
        (op) => op.type === "saveVersionedDraft",
      );
      expect(saves).toHaveLength(3);
      expect(saves[1]?.operationId).toBe(saves[0]?.operationId);
      expect(saves[2]?.operationId).not.toBe(saves[0]?.operationId);
      expect(saves[2]?.expectedDraftVersion).toBe(2);
    });

    it("stops autosave on a real revision conflict", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        return Response.json(
          {
            error: {
              code: "game_revision_conflict",
              message: "Saved in another tab.",
              path: null,
            },
          },
          { status: 409 },
        );
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Conflict Gem" } : s,
          ),
        }));
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await settleWithFakeTimers(
        () =>
          screen.queryByRole("button", {
            name: "Compare with latest saved draft",
          }) !== null && isSaveIdle(),
      );
      expect(
        screen.getByRole("button", {
          name: "Compare with latest saved draft",
        }),
      ).toBeInTheDocument();
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);
    });

    it("backs off on repeated failures without flooding and retries when connection returns", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      let failSaves = true;
      server.setIntercept((op) => {
        if (op.type === "saveVersionedDraft" && failSaves) {
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "502 Bad Gateway",
                path: null,
              },
            },
            { status: 502 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Backoff Gem" } : s,
          ),
        }));
      });

      // 1st attempt at 750ms
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 1);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);

      // Should not fire again at 750ms (must back off)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);

      // 2nd attempt fires by 1.5s
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 2);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(2);

      // 3rd attempt backs off further (>= 3s, so not at 1.6s)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_600);
      });
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(2);

      // Connection returns -> recovers promptly
      failSaves = false;
      act(() => {
        window.dispatchEvent(new Event("online"));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      await awaitSaveSettled(server, 3);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(3);
      expect(draft.dirty.get()).toBe(false);
    });

    it("reconciles a lost save answer even after undoing back to the saved state", async () => {
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      const seenOps = new Map<string, number>();
      let loseFirstAnswer = true;
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        const opId = String(op.operationId);
        const cached = seenOps.get(opId);
        if (cached !== undefined) {
          return Response.json({
            gameId: String(op.gameId),
            draftVersion: cached,
          });
        }
        const res = server.handleOperation(op);
        const item = server.games.get(String(op.gameId));
        if (item) seenOps.set(opId, item.draftVersion);
        if (loseFirstAnswer) {
          loseFirstAnswer = false;
          throw new TypeError("Lost save response");
        }
        return res;
      });

      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Undone Gem" } : s,
          ),
        }));
      });
      await waitFor(() =>
        expect(server.games.get(GAME_1)?.draftVersion).toBe(2),
      );

      // Undo back to original saved value (draft looks clean locally)
      act(() => {
        draft.undo();
      });
      expect(draft.dirty.get()).toBe(false);

      // Recovery still replays op1 idempotently and saves the undone state as v3
      await waitFor(
        () => {
          expect(server.games.get(GAME_1)?.draftVersion).toBe(3);
          expect(draft.dirty.get()).toBe(false);
        },
        { timeout: 4_000 },
      );
      expect(server.games.get(GAME_1)?.editor).not.toContain("Undone Gem");
    });

    it("does not replay a definitively rejected payload after the user edits", async () => {
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        if (String(op.editor).includes("Invalid Gem")) {
          return Response.json(
            {
              error: {
                code: "invalid_game_request",
                message: "Invalid symbol name.",
                path: null,
              },
            },
            { status: 400 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Bad edit", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Invalid Gem" } : s,
          ),
        }));
      });
      await waitFor(() =>
        expect(
          server.operations.filter((op) => op.type === "saveVersionedDraft"),
        ).toHaveLength(1),
      );

      act(() => {
        draft.edit("Fix edit", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Valid Gem" } : s,
          ),
        }));
      });
      await waitFor(
        () => {
          expect(draft.dirty.get()).toBe(false);
          expect(
            server.operations.filter((op) => op.type === "saveVersionedDraft"),
          ).toHaveLength(2);
        },
        { timeout: 4_000 },
      );
      expect(server.games.get(GAME_1)?.editor).toContain("Valid Gem");
    });

    it("stops autosave on a permanent 4xx refusal, says this version isn't saved, and retries only on next edit or manual save", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        if (String(op.editor).includes("Invalid Gem")) {
          return Response.json(
            {
              error: {
                code: "invalid_game_request",
                message: "Draft payload rejected by server.",
                path: null,
              },
            },
            { status: 400 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Bad edit", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Invalid Gem" } : s,
          ),
        }));
      });

      // 1st autosave fails with 400 -> stops retrying, keeps work in editor, shows plain message
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 1);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);
      expect(draft.dirty.get()).toBe(true);
      expect(screen.getByRole("alert")).toHaveTextContent(
        /Draft payload rejected by server\..*isn’t saved/iu,
      );

      // Even after long waits and online event, autosave must NOT repeat the refused version
      await act(async () => {
        await vi.advanceTimersByTimeAsync(35_000);
        window.dispatchEvent(new Event("online"));
        await vi.advanceTimersByTimeAsync(2_000);
      });
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);
      expect(draft.dirty.get()).toBe(true);
    });

    it("clears the refusal on manual save so a subsequent transient 503 still retries", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      let phase: "400" | "503" | "200" = "400";
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        if (phase === "400") {
          return Response.json(
            {
              error: {
                code: "invalid_game_request",
                message: "Draft payload rejected by server.",
                path: null,
              },
            },
            { status: 400 },
          );
        }
        if (phase === "503") {
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "503 Service Unavailable",
                path: null,
              },
            },
            { status: 503 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;
      act(() => {
        draft.edit("Bad edit", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Edited Gem" } : s,
          ),
        }));
      });

      // 1st autosave fails with 400
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 1);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(1);

      // User presses Save manually -> hits transient 503 -> autosave must resume retrying
      phase = "503";
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      });
      await awaitSaveSettled(server, 2);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(2);

      // Server recovers -> autosave retries and succeeds
      phase = "200";
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await awaitSaveSettled(server, 3);
      expect(
        server.operations.filter((op) => op.type === "saveVersionedDraft"),
      ).toHaveLength(3);
      expect(draft.dirty.get()).toBe(false);
    });

    it("keeps a second replacement held when replaying an earlier failed replacement", async () => {
      vi.useFakeTimers();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      const replayGate = deferred<Response>();
      let saveCalls = 0;
      server.setIntercept((op) => {
        if (op.type !== "saveVersionedDraft") return undefined;
        saveCalls += 1;
        if (saveCalls === 1) {
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "502 Bad Gateway",
                path: null,
              },
            },
            { status: 502 },
          );
        }
        if (saveCalls === 2) return replayGate.promise;
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;

      // First replacement fails on manual save
      act(() => {
        draft.edit("Replace 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Replacement 1" } : s,
          ),
        }));
        draft.holdSaving("replaced");
      });
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
      });
      await awaitSaveSettled(server, 1);
      expect(saveCalls).toBe(1);

      // Edit again and trigger manual save to replay Replacement 1
      act(() => {
        draft.edit("Edit after R1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Between R1 and R2" } : s,
          ),
        }));
      });
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Retry save" }));
      });
      await settleWithFakeTimers(() => saveCalls === 2);
      expect(saveCalls).toBe(2);

      // While Replacement 1 replay is in flight, Replacement 2 arrives
      act(() => {
        draft.edit("Replace 2", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Replacement 2" } : s,
          ),
        }));
        draft.holdSaving("replaced");
      });

      act(() => {
        replayGate.settle(Response.json({ gameId: GAME_1, draftVersion: 2 }));
      });
      await settleWithFakeTimers(() => isSaveIdle());

      // Replacement 2 must still be held, dirty, and never auto-saved
      expect(draft.savingHeld.get()).toBe("replaced");
      expect(draft.dirty.get()).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(900);
      });
      expect(saveCalls).toBe(2);
    });

    it("settles deterministic retries and follow-up edits even when crypto.subtle.digest resolves asynchronously after fake timers advance", async () => {
      vi.useFakeTimers();
      delayDigest();
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      let failFirst = true;
      server.setIntercept((op) => {
        if (op.type === "saveVersionedDraft" && failFirst) {
          failFirst = false;
          return Response.json(
            {
              error: {
                code: "internal_error",
                message: "502 Bad Gateway",
                path: null,
              },
            },
            { status: 502 },
          );
        }
        return undefined;
      });
      const { draft, view } = renderHistory();
      activeUnmount = view.unmount;

      act(() => {
        draft.edit("Edit 1", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Slow Digest 1" } : s,
          ),
        }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(800);
      });
      await awaitSaveSettled(server, 1);
      expect(saveCount(server)).toBe(1);
      expect(draft.dirty.get()).toBe(true);

      act(() => {
        draft.edit("Edit 2", (value) => ({
          ...value,
          symbols: value.symbols.map((s, i) =>
            i === 0 ? { ...s, name: "Slow Digest 2" } : s,
          ),
        }));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_000);
      });
      await awaitSaveSettled(server, 3);
      const saves = server.operations.filter(
        (op) => op.type === "saveVersionedDraft",
      );
      expect(saves).toHaveLength(3);
      expect(saves[1]?.operationId).toBe(saves[0]?.operationId);
      expect(saves[2]?.operationId).not.toBe(saves[0]?.operationId);
      expect(draft.dirty.get()).toBe(false);
      expect(server.games.get(GAME_1)?.editor).toContain("Slow Digest 2");
    });
  });

  describe("after the whole game was replaced", () => {
    const hint =
      "Ask Studio replaced this game, so your changes wait until you save.";
    const pastAutosave = () =>
      act(() => new Promise((resolve) => window.setTimeout(resolve, 900)));
    type Draft = ReturnType<typeof renderHistory>["draft"];
    const rename = (draft: Draft, name: string) =>
      act(() =>
        draft.edit(name, (value) => ({
          ...value,
          symbols: value.symbols.map((symbol, index) =>
            index === 0 ? { ...symbol, name } : symbol,
          ),
        })),
      );
    function replace(draft: Draft) {
      rename(draft, "Replacement");
      act(() => draft.holdSaving("replaced"));
    }
    function open() {
      const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
      const { draft } = renderHistory();
      const saves = () =>
        server.operations.filter((op) => op.type === "saveVersionedDraft")
          .length;
      const stored = () => server.games.get(GAME_1)?.editor;
      return { server, draft, saves, stored };
    }

    it("saves nothing by itself until a Save, then goes on as before", async () => {
      const user = userEvent.setup();
      const { draft, saves, stored } = open();
      const before = stored();
      replace(draft);
      await pastAutosave();
      expect(saves()).toBe(0);
      expect(screen.getByText(hint)).toBeVisible();
      rename(draft, "Later edit");
      await pastAutosave();
      expect(saves()).toBe(0);
      expect(stored()).toBe(before);

      await user.click(screen.getByRole("button", { name: "Save draft" }));
      await waitFor(() => expect(draft.dirty.get()).toBe(false));
      expect(stored()).toContain("Later edit");
      expect(screen.queryByText(hint)).toBeNull();
      rename(draft, "Ordinary edit");
      await waitFor(() => expect(stored()).toContain("Ordinary edit"), {
        timeout: 3000,
      });
    });

    it("waits again after Undo and Redo, but not for an edit made after Undo", async () => {
      const { draft, saves, stored } = open();
      replace(draft);
      act(() => draft.undo());
      expect(draft.dirty.get()).toBe(false);
      expect(screen.queryByText(hint)).toBeNull();
      act(() => draft.redo());
      await pastAutosave();
      expect(saves()).toBe(0);
      expect(screen.getByText(hint)).toBeVisible();

      act(() => draft.undo());
      rename(draft, "Ordinary edit");
      await waitFor(() => expect(stored()).toContain("Ordinary edit"), {
        timeout: 3000,
      });
    });

    it("saves an earlier edit by itself once Undo takes the replacement away", async () => {
      const { draft, saves, stored } = open();
      rename(draft, "Earlier edit");
      replace(draft);
      act(() => draft.undo());
      expect(screen.queryByText(hint)).toBeNull();
      await waitFor(() => expect(stored()).toContain("Earlier edit"), {
        timeout: 3000,
      });

      act(() => draft.redo());
      expect(screen.getByText(hint)).toBeVisible();
      await pastAutosave();
      expect(saves()).toBe(1);
    });

    it("still waits when a save from before it finishes after it", async () => {
      const { server, draft, saves, stored } = open();
      const gate = deferred<undefined>();
      server.setIntercept((op) =>
        op.type === "saveVersionedDraft" ? gate.promise : undefined,
      );
      rename(draft, "Earlier edit");
      await waitFor(() => expect(saves()).toBe(1), { timeout: 3000 });
      replace(draft);
      await act(async () => {
        gate.settle(undefined);
        await gate.promise;
      });
      await waitFor(() => expect(stored()).toContain("Earlier edit"));
      await pastAutosave();
      expect(saves()).toBe(1);
      expect(stored()).toContain("Earlier edit");
      expect(draft.dirty.get()).toBe(true);
    });
  });

  it("enters deleted-draft recovery when PersonalLibrary hits 404 game_not_found after a cross-tab delete", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "My Slot")]);
    renderHistory();

    // Wait for clean mount to load revisions, open Saved history, then delete the game in another tab
    await waitFor(() =>
      expect(server.operations.some((op) => op.type === "revisions")).toBe(
        true,
      ),
    );
    server.games.delete(GAME_1);

    await user.click(screen.getByText("Personal library"));
    await user.click(
      await screen.findByRole("button", { name: "Save draft as template" }),
    );

    // SavedHistory must enter deleted-draft recovery and omit dead sourceGameId
    expect(
      await screen.findByRole("region", { name: "Deleted draft recovery" }),
    ).toBeVisible();

    // The library closed, so the recovery choices show. Retrying from a
    // reopened library omits sourceGameId and succeeds.
    expect(
      screen.queryByRole("dialog", { name: "Personal library" }),
    ).toBeNull();
    await user.click(screen.getByText("Personal library"));
    await user.click(
      await screen.findByRole("button", { name: "Save draft as template" }),
    );
    await waitFor(() => {
      const templateOps = server.operations.filter(
        (op) => op.type === "saveStudioTemplate",
      );
      expect(templateOps).toHaveLength(2);
      expect(templateOps[0]).toHaveProperty("sourceGameId", GAME_1);
      expect(templateOps[1]).not.toHaveProperty("sourceGameId");
    });
  });

  it("aborts archiving and shows an error when checking game sharing status fails transiently", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([
      makeGame(GAME_1, "Public Slot", { visibility: "public" }),
    ]);
    server.setIntercept((op) => {
      if (op.type === "detail") {
        return Response.json(
          {
            error: {
              code: "service_unavailable",
              message: "Service temporarily unavailable.",
              path: null,
            },
          },
          { status: 503 },
        );
      }
      return undefined;
    });
    const { close } = renderHistory();

    await user.click(await screen.findByRole("button", { name: "Archive" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Could not verify this game’s sharing status before archiving/i,
    );
    expect(server.operations.some((op) => op.type === "setArchived")).toBe(
      false,
    );
    expect(close).not.toHaveBeenCalled();
  });
});

describe("Back or Forward over a saved game's dialogs", () => {
  beforeAll(loadOnDemandCode, 60_000);
  afterEach(resetToasts);
  const heading = (name: string) =>
    screen.findByRole("heading", { level: 1, name });
  const settle = () =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
  const go = async (delta: number) => {
    await act(async () => {
      await new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
        window.history.go(delta);
      });
    });
    await settle();
  };
  const noDialog = () => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  };

  async function setup() {
    window.history.pushState(
      null,
      "",
      `/?studio-draft=${GAME_1}&studio-preview=game`,
    );
    const user = userEvent.setup();
    // Archiving a public game asks first.
    const server = createMockGamesServer([
      makeGame(GAME_1, "Alpha", { visibility: "public" }),
    ]);
    render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={createPreviewPersistence(OWNER, () => null)}
      />,
    );
    await heading("Overview");
    await user.click(screen.getByRole("button", { name: "Reels" }));
    await heading("Reels");
    const manage = async (name: string) => {
      await user.click(document.querySelector(".studio-shell-gsw")!);
      await user.click(await screen.findByRole("button", { name }));
    };
    /** Holds a request until the test answers it. */
    const hold = (type: string) => {
      const answer = deferred<Response | undefined>();
      server.setIntercept((op) =>
        op.type === type ? answer.promise : undefined,
      );
      return async (failed: boolean) => {
        answer.settle(
          failed
            ? Response.json(
                {
                  error: {
                    code: "busy",
                    message: "The server is busy.",
                    path: null,
                  },
                },
                { status: 503 },
              )
            : undefined,
        );
        await settle();
      };
    };
    const sent = (type: string) =>
      waitFor(() =>
        expect(server.operations.map((op) => op.type)).toContain(type),
      );
    return { user, server, manage, hold, sent };
  }

  const dialogs = [
    ["Rename", "dialog", "Save name", "renameGame", "Renaming"],
    ["Archive", "alertdialog", "Archive game", "setArchived", "Archiving"],
    [
      "Delete permanently",
      "alertdialog",
      "Delete permanently",
      "deleteGame",
      "Deleting",
    ],
  ] as const;

  it.each(dialogs)("closes %s for good", async (name, role) => {
    const { manage } = await setup();
    await manage(name);
    await screen.findByRole(role, { name: /Alpha|Rename game/u });
    await go(-1);
    noDialog();
    expect(await heading("Overview")).toHaveFocus();
    await go(1);
    expect(await heading("Reels")).toHaveFocus();
    noDialog();
  });

  it.each(dialogs)(
    "lets %s finish, and says when it failed",
    async (name, role, confirm, type, action) => {
      const { user, server, manage, hold, sent } = await setup();
      await manage(name);
      const answer = hold(type);
      const dialog = await screen.findByRole(role, {
        name: /Alpha|Rename game/u,
      });
      await user.click(within(dialog).getByRole("button", { name: confirm }));
      await sent(type);
      await go(-1);
      noDialog();
      expect(await heading("Overview")).toHaveFocus();
      await answer(true);
      noDialog();
      expect(
        screen.getByText(`${action} didn’t finish. The server is busy.`),
      ).toBeVisible();
      // Said once, also in the game menu that reports other failures.
      await user.click(document.querySelector(".studio-shell-gsw")!);
      expect(screen.getAllByText(/The server is busy\./u)).toHaveLength(1);
      await user.keyboard("{Escape}");

      // The next try starts clean, and works.
      server.setIntercept();
      await manage(name);
      const again = await screen.findByRole(role, {
        name: /Alpha|Rename game/u,
      });
      expect(again).not.toHaveTextContent("The server is busy.");
      expect(
        within(again).getByRole("button", { name: confirm }),
      ).toBeEnabled();
    },
  );

  it("shows the new name once a rename finishes behind Back", async () => {
    const { user, manage, hold, sent } = await setup();
    await manage("Rename");
    const answer = hold("renameGame");
    const dialog = await screen.findByRole("dialog", { name: "Rename game" });
    await user.clear(within(dialog).getByRole("textbox"));
    await user.type(within(dialog).getByRole("textbox"), "Omega");
    await user.click(within(dialog).getByRole("button", { name: "Save name" }));
    await sent("renameGame");
    await go(-1);
    await answer(false);
    noDialog();
    expect(document.querySelector(".studio-shell-gsw")).toHaveTextContent(
      "Omega",
    );
    expect(await heading("Overview")).toHaveFocus();
  });

  it("says when saving a template failed behind Back", async () => {
    const { user, manage, hold, sent } = await setup();
    await manage("Personal library");
    const answer = hold("saveStudioTemplate");
    await user.click(
      await screen.findByRole("button", { name: "Save draft as template" }),
    );
    await sent("saveStudioTemplate");
    await go(-1);
    noDialog();
    await answer(true);
    expect(
      screen.getByText(
        "Saving the template didn’t finish. The server is busy.",
      ),
    ).toBeVisible();
  });

  it("sends one rename while Home and Forward replace the menu", async () => {
    window.history.pushState(null, "", "/");
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "Alpha")]);
    render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={createPreviewPersistence(OWNER, () => null)}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Open Alpha" }));
    await heading("Overview");
    const menu = () => user.click(document.querySelector(".studio-shell-gsw")!);
    const answer = deferred<Response | undefined>();
    server.setIntercept((op) =>
      op.type === "renameGame" ? answer.promise : undefined,
    );
    await menu();
    await user.click(await screen.findByRole("button", { name: "Rename" }));
    const dialog = await screen.findByRole("dialog", { name: "Rename game" });
    await user.clear(within(dialog).getByRole("textbox"));
    await user.type(within(dialog).getByRole("textbox"), "Omega");
    await user.click(within(dialog).getByRole("button", { name: "Save name" }));

    await go(-1);
    // Home's own list can't send a second one either.
    await user.click(
      await screen.findByRole("button", { name: "Actions for Alpha" }),
    );
    expect(
      await screen.findByRole("button", { name: "Rename Alpha" }),
    ).toBeDisabled();
    await user.keyboard("{Escape}");
    await go(1);
    await heading("Overview");
    await menu();
    const again = await screen.findByRole("button", { name: "Rename" });
    expect(again).toBeDisabled();

    answer.settle(undefined);
    await settle();
    expect(again).toBeEnabled();
    expect(
      server.operations.filter((op) => op.type === "renameGame"),
    ).toHaveLength(1);
  });

  it("still names the reason once the game was archived elsewhere", async () => {
    const { user, server, manage, hold, sent } = await setup();
    await manage("Rename");
    const answer = hold("renameGame");
    const dialog = await screen.findByRole("dialog", { name: "Rename game" });
    await user.click(within(dialog).getByRole("button", { name: "Save name" }));
    await sent("renameGame");
    await go(-1);
    server.games.get(GAME_1)!.archivedAt = 1_700_000_900;
    await answer(false);
    expect(
      screen.getByText(/^Renaming didn’t finish\. Restore the archived game/u),
    ).toBeVisible();
    expect(
      screen.getByText(
        "This game is archived. Your edits are still in this tab.",
      ),
    ).toBeVisible();
  });

  /** Opens Alpha from Home, so Back and Forward move between the two. */
  async function openFromHome() {
    window.history.pushState(null, "", "/");
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "Alpha")]);
    const persistence = createPreviewPersistence(OWNER, () => null);
    const { History } = persistence;
    const opened: { draft?: PreviewHistoryProps<LinesDraft>["draft"] } = {};
    render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={{
          ...persistence,
          History: (props) => {
            opened.draft = props.draft;
            return <History {...props} />;
          },
        }}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "Open Alpha" }));
    await heading("Overview");
    const menu = () => user.click(document.querySelector(".studio-shell-gsw")!);
    return { user, server, opened, menu };
  }

  it.each(["before", "after"])(
    "keeps what a save wrote when it lands %s a late rename",
    async (order) => {
      const { user, server, opened, menu } = await openFromHome();
      const rename = deferred<Response | undefined>();
      const save = deferred<Response | undefined>();
      server.setIntercept((op) => {
        if (op.type === "renameGame") return rename.promise;
        if (op.type === "saveVersionedDraft") return save.promise;
        return undefined;
      });
      await menu();
      await user.click(await screen.findByRole("button", { name: "Rename" }));
      const dialog = await screen.findByRole("dialog", { name: "Rename game" });
      await user.clear(within(dialog).getByRole("textbox"));
      await user.type(within(dialog).getByRole("textbox"), "Omega");
      await user.click(
        within(dialog).getByRole("button", { name: "Save name" }),
      );
      await go(-1);
      await go(1);
      await heading("Overview");
      const edit = (name: string) =>
        act(() =>
          opened.draft!.edit("Rename symbol", (value) => ({
            ...value,
            symbols: value.symbols.map((symbol, index) =>
              index ? symbol : { ...symbol, name },
            ),
          })),
        );
      const saves = () =>
        server.operations.filter((op) => op.type === "saveVersionedDraft");
      const answerRename = async () => {
        rename.settle(undefined);
        await settle();
      };
      const answerSave = async () => {
        save.settle(undefined);
        await settle();
      };
      edit("First");
      await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
      if (order === "before") {
        await answerSave();
        await answerRename();
      } else {
        await answerRename();
        await answerSave();
      }
      const title = () => document.querySelector(".studio-shell-gsw");
      expect(title()).toHaveTextContent("Omega");

      edit("Second");
      await waitFor(() => expect(saves()).toHaveLength(2), { timeout: 3000 });
      await settle();
      expect(saves()[1]?.expectedDraftVersion).toBe(
        Number(saves()[0]?.expectedDraftVersion) + 1,
      );
      expect(title()).toHaveTextContent("Omega");
    },
  );

  it.each(["behind a second Back", "in the same turn as the rename"])(
    "keeps the new title when a save finishes %s",
    async (when) => {
      const { user, server, opened, menu } = await openFromHome();
      const rename = deferred<Response | undefined>();
      const save = deferred<Response | undefined>();
      server.setIntercept((op) => {
        if (op.type === "renameGame") return rename.promise;
        if (op.type === "saveVersionedDraft") return save.promise;
        return undefined;
      });
      await menu();
      await user.click(await screen.findByRole("button", { name: "Rename" }));
      const dialog = await screen.findByRole("dialog", { name: "Rename game" });
      await user.clear(within(dialog).getByRole("textbox"));
      await user.type(within(dialog).getByRole("textbox"), "Omega");
      await user.click(
        within(dialog).getByRole("button", { name: "Save name" }),
      );
      await go(-1);
      await go(1);
      await heading("Overview");
      act(() =>
        opened.draft!.edit("Rename symbol", (value) => ({
          ...value,
          symbols: value.symbols.map((symbol, index) =>
            index ? symbol : { ...symbol, name: "First" },
          ),
        })),
      );
      const saves = () =>
        server.operations.filter((op) => op.type === "saveVersionedDraft");
      await waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
      // A save names no title, so it can't undo the rename on the server.
      expect(saves()[0]).not.toHaveProperty("title");
      expect(JSON.stringify(saves()[0])).not.toContain("Alpha");

      if (when === "behind a second Back") await go(-1);
      // Nothing renders between the two answers.
      await act(async () => {
        rename.settle(undefined);
        await new Promise((resolve) => setTimeout(resolve, 20));
        save.settle(undefined);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      if (when === "behind a second Back") await go(1);
      await heading("Overview");
      expect(opened.draft!.dirty.get()).toBe(false);
      expect(document.querySelector(".studio-shell-gsw")).toHaveTextContent(
        "Omega",
      );
    },
  );

  it.each([
    ["Rename", "Save name", "renameGame", "Renaming"],
    ["Archive", null, "setArchived", "Archiving"],
    ["Delete", "Delete permanently", "deleteGame", "Deleting"],
  ])(
    "says when %s from Home’s list failed after leaving Home",
    async (name, confirm, type, action) => {
      const { user, server } = await openFromHome();
      await go(-1);
      const answer = deferred<Response | undefined>();
      server.setIntercept((op) =>
        op.type === type ? answer.promise : undefined,
      );
      await user.click(
        await screen.findByRole("button", { name: "Actions for Alpha" }),
      );
      await user.click(
        await screen.findByRole("button", { name: `${name} Alpha` }),
      );
      if (confirm)
        await user.click(screen.getByRole("button", { name: confirm }));
      await waitFor(() =>
        expect(server.operations.map((op) => op.type)).toContain(type),
      );
      await go(1);
      await heading("Overview");
      answer.settle(
        Response.json(
          {
            error: {
              code: "busy",
              message: "The server is busy.",
              path: null,
            },
          },
          { status: 503 },
        ),
      );
      await settle();
      expect(
        screen.getByText(`${action} didn’t finish. The server is busy.`),
      ).toBeVisible();
      expect(screen.getAllByText(/The server is busy\./u)).toHaveLength(1);
    },
  );

  it("goes Home once a deletion finishes behind Back", async () => {
    const { user, server, manage, hold, sent } = await setup();
    await manage("Delete permanently");
    const answer = hold("deleteGame");
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: "Delete permanently",
      }),
    );
    await sent("deleteGame");
    await go(-1);
    await answer(false);
    await heading("Your games");
    noDialog();
    expect(server.games.size).toBe(0);
  });

  it("doesn't ask about archiving after Back", async () => {
    const { server, manage, hold, sent } = await setup();
    const answer = hold("detail");
    await manage("Archive");
    await sent("detail");
    await go(-1);
    await answer(false);
    noDialog();
    expect(await heading("Overview")).toHaveFocus();
    expect(server.games.get(GAME_1)?.archivedAt).toBeNull();
  });
});

describe("component-level useStudioSavedGameId() propagation across Generate, Sweep, and Optimize", () => {
  function stubGenerationEndpoint() {
    const submittedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const path = requestUrl(input);
        if (path === "/api/auth/me") {
          return Promise.resolve(
            Response.json({ username: OWNER, role: "member" }),
          );
        }
        if (path === "/api/generation/jobs" && typeof init?.body === "string") {
          const parsed = JSON.parse(init.body) as Record<string, unknown>;
          submittedBodies.push(parsed);
          return Promise.resolve(
            Response.json(
              {
                error: {
                  code: "game_archived",
                  message: "Restore the archived game before making changes.",
                  path: null,
                },
              },
              { status: 409 },
            ),
          );
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );
    return submittedBodies;
  }

  const noop = () => {};
  function InspectorWrapper({
    stage,
    children,
  }: {
    stage: Stage;
    children: React.ReactNode;
  }) {
    const host = useStageInspectorHost(noop, noop);
    return (
      <StageInspectorHostProvider store={host.store}>
        <StageInspectorScopeProvider
          stageId={stage}
          active
          openInspector={noop}
          closeInspector={noop}
        >
          {children}
        </StageInspectorScopeProvider>
        <StageInspectorPortalHosts
          stages={[stage]}
          activeStage={stage}
          available
          setStageHost={host.setStageHost}
        />
      </StageInspectorHostProvider>
    );
  }

  /** The runs a first save would link. */
  async function listedRuns(runs: DraftRuns) {
    const link = vi.fn<LinkRuns>().mockResolvedValue("deleted");
    runs.claim(OWNER, GAME_1, link)();
    await Promise.resolve();
    return link.mock.calls[0]?.[1] ?? [];
  }

  it.each([
    { label: "a saved game", gameId: GAME_1, listed: false },
    { label: "an unsaved draft", gameId: undefined, listed: true },
  ])(
    "submits a sweep from $label (listed: $listed)",
    async ({ gameId, listed }) => {
      const user = userEvent.setup();
      const submittedBodies = stubGenerationEndpoint();
      const draft = createStudioDraft(
        decodeLinesDraft(orchardLines),
        decodeLinesDraft,
        "base",
      );
      const param = sweepParameters(draft.revision.get().value).find(
        (p) =>
          p.kind === "paytable-award" &&
          p.label.includes("Diamond") &&
          Number(p.amount) > Number(p.increment),
      )!;
      if (param.kind !== "paytable-award")
        throw new Error("Expected paytable award");
      const centerAmount = Number(param.amount);
      const step = Number(param.increment);

      const runs = createDraftRuns();
      render(
        <DraftRunsProvider value={runs}>
          <GenerationSelectionProvider owner={OWNER} storage="memory">
            <StudioSavedGameIdProvider gameId={gameId}>
              <InspectorWrapper stage="analyze">
                <ParameterSweep draft={draft} owner={OWNER} />
              </InspectorWrapper>
            </StudioSavedGameIdProvider>
          </GenerationSelectionProvider>
        </DraftRunsProvider>,
      );

      await user.selectOptions(
        screen.getByRole("combobox", { name: "Parameter" }),
        param.key,
      );
      const lowerInput = screen.getByRole("textbox", { name: /Lower bound/i });
      const upperInput = screen.getByRole("textbox", { name: /Upper bound/i });
      await user.clear(lowerInput);
      await user.type(lowerInput, String(centerAmount - step));
      await user.clear(upperInput);
      await user.type(upperInput, String(centerAmount + step));
      const action =
        analyzeActionState(draft).get().views?.["Parameter Sweep"]?.primary;
      expect(action).toMatchObject({ label: "Run sweep", disabled: false });
      act(() => action?.onClick());
      await waitFor(() =>
        expect(submittedBodies.length).toBeGreaterThanOrEqual(1),
      );
      expect(submittedBodies[0]?.gameId).toBe(gameId);
      expect(submittedBodies[0]?.sweep).toBeDefined();
      expect(await listedRuns(runs)).toEqual(
        listed ? submittedBodies.map(({ id }) => id) : [],
      );
    },
  );

  it.each([
    { label: "an unsaved draft", gameId: undefined, listed: true },
    { label: "a saved game", gameId: GAME_1, listed: false },
  ])(
    "submits a search from $label (listed: $listed)",
    async ({ gameId, listed }) => {
      const submittedBodies = stubGenerationEndpoint();
      const draft = createStudioDraft(
        decodeLinesDraft(orchardLines),
        decodeLinesDraft,
        "base",
      );
      const runs = createDraftRuns();
      render(
        <DraftRunsProvider value={runs}>
          <GenerationSelectionProvider owner={OWNER} storage="memory">
            <StudioSavedGameIdProvider gameId={gameId}>
              <InspectorWrapper stage="generate">
                <Generate
                  stage="generate"
                  draft={draft}
                  available={["game", "targets", "generate"]}
                  openStage={noop}
                  inspect={noop}
                />
              </InspectorWrapper>
            </StudioSavedGameIdProvider>
          </GenerationSelectionProvider>
        </DraftRunsProvider>,
      );
      const start = generateActionState(draft).get()?.actions.primary;
      expect(start?.label).toBe("Start search");
      act(() => start?.onClick());
      await waitFor(() => expect(submittedBodies).toHaveLength(1));
      expect(submittedBodies[0]?.driver).toBe("lines-generation-v1");
      expect(submittedBodies[0]?.gameId).toBe(gameId);
      expect(await listedRuns(runs)).toEqual(
        listed ? [submittedBodies[0]?.id] : [],
      );
    },
  );

  it("lets no late recovery interrupt a sweep the member started", async () => {
    const submittedBodies = stubGenerationEndpoint();
    const draft = createStudioDraft(
      decodeLinesDraft(orchardLines),
      decodeLinesDraft,
      "base",
    );
    const never = () => new Promise<never>(() => undefined);
    const answer = fetch;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      requestUrl(input) === "/api/generation/history"
        ? never()
        : answer(input, init),
    );
    const Recovery = () => <p>{useGenerationSelection()?.recoveryStatus}</p>;
    render(
      <GenerationSelectionProvider
        owner={OWNER}
        draftScopeKey="draft"
        savedGameId={GAME_1}
        resolveCurrentDraft={never}
      >
        <Recovery />
        <InspectorWrapper stage="analyze">
          <ParameterSweep draft={draft} owner={OWNER} />
        </InspectorWrapper>
      </GenerationSelectionProvider>,
    );
    expect(screen.getByText("checking")).toBeInTheDocument();
    const user = userEvent.setup();
    const param = sweepParameters(draft.revision.get().value).find(
      (p) =>
        p.kind === "paytable-award" &&
        p.label.includes("Diamond") &&
        Number(p.amount) > Number(p.increment),
    )!;
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Parameter" }),
      param.key,
    );
    act(() =>
      analyzeActionState(draft)
        .get()
        .views?.["Parameter Sweep"]?.primary?.onClick(),
    );
    await waitFor(() => expect(submittedBodies).not.toHaveLength(0));
    expect(screen.getByText("idle")).toBeInTheDocument();
  });

  it("propagates useStudioSavedGameId() from FitView component and omits gameId on ephemeral runs", async () => {
    const user = userEvent.setup();
    const submittedBodies = stubGenerationEndpoint();
    const draft = createStudioDraft(
      decodeLinesDraft(orchardLines),
      decodeLinesDraft,
      "base",
    );

    render(
      <StudioViewerProvider viewer={OWNER}>
        <StudioSavedGameIdProvider gameId={GAME_1}>
          <InspectorWrapper stage="optimize">
            <FitView
              stage="optimize"
              draft={draft}
              available={["game", "targets", "optimize", "generate"]}
              openStage={noop}
              inspect={noop}
            />
          </InspectorWrapper>
        </StudioSavedGameIdProvider>
      </StudioViewerProvider>,
    );

    const runButtons = await screen.findAllByRole("button", {
      name: /Run optimization/i,
    });
    await user.click(runButtons[0]!);
    await waitFor(() =>
      expect(submittedBodies.length).toBeGreaterThanOrEqual(1),
    );
    expect(submittedBodies[0]?.gameId).toBe(GAME_1);
    expect(submittedBodies[0]?.driver).toBe("lines-optimizer-v2");

    // Ephemeral tour runs omit gameId; lattice runs propagate gameId
    const session = fitSession(draft);
    await session.start(OWNER, { gameId: GAME_1, ephemeral: true });
    expect(submittedBodies[1]?.gameId).toBeUndefined();
    expect(submittedBodies[1]?.ephemeral).toBe(true);

    session.setStrategy("lattice");
    await session.start(OWNER, { gameId: GAME_1 });
    expect(submittedBodies[2]?.gameId).toBe(GAME_1);
    expect(submittedBodies[2]?.driver).toBe("lines-optimizer-v1");
  });

  it("adopts artwork and the theme only with presentation", () => {
    const plain = decodeLinesDraft(orchardLines);
    const dressed = decodeLinesDraft({
      ...orchardLines,
      symbols: orchardLines.symbols.map((symbol) => ({
        ...symbol,
        artwork: {
          assetId: "a".repeat(64),
          mimeType: "image/webp",
          width: 32,
          height: 32,
          fit: "cover",
        },
      })),
      themeKit: themePresets["crimson-royal"],
    });
    const adopted = adoptRevisionParts(plain, dressed, ["presentation"]);
    expect(adopted).toEqual(dressed);
    expect(linesAuthoringJson(adopted)).toBe(linesAuthoringJson(plain));
    expect(adoptRevisionParts(plain, dressed, ["lines", "targets"])).toEqual(
      plain,
    );
    // Adopting an undecorated revision removes both.
    expect(adoptRevisionParts(dressed, plain, ["presentation"])).toEqual(plain);
    expect(adoptRevisionParts(dressed, plain, ["lines"]).themeKit).toEqual(
      themePresets["crimson-royal"],
    );
  });

  it("enforces cross-dimension and layout compatibility in adoptRevisionParts", () => {
    const grid6x4 = resizeDraftDimensions(decodeLinesDraft(orchardLines), {
      reels: 6,
      rows: 4,
    });
    const grid6x4Renamed = decodeLinesDraft({
      ...grid6x4,
      symbols: grid6x4.symbols.map((sym) =>
        sym.id === "cherry" ? { ...sym, name: "Crimson Cherry" } : sym,
      ),
    });
    const grid3x3 = resizeDraftDimensions(decodeLinesDraft(orchardLines), {
      reels: 3,
      rows: 3,
    });

    // Dimension-independent presentation & targets adopt across any grid size
    const adopted = adoptRevisionParts(grid3x3, grid6x4Renamed, [
      "presentation",
      "targets",
    ]);
    expect(adopted.symbols[0]?.name).toBe("Crimson Cherry");
    expect(draftDimensions(adopted)).toEqual({ reels: 3, rows: 3 });

    // Dimension-dependent groups reject mismatched dimensions with resize/fork guidance
    for (const group of ["lines", "payouts", "features"] as const) {
      expect(() =>
        adoptRevisionParts(grid3x3, grid6x4Renamed, [group]),
      ).toThrow(/resize.*fork/iu);
    }

    // Incompatible staggered layout rejects conflicting lines
    const staggered6x4 = resizeDraftDimensions(
      grid6x4,
      { reels: 6, rows: 4 },
      { heights: [1, 4, 4, 4, 4, 4], inactive: [] },
    );
    const highLineRev = decodeLinesDraft({
      ...grid6x4,
      lines: [{ id: "row-3", rows: [3, 3, 3, 3, 3, 3] }],
    });
    expect(() =>
      adoptRevisionParts(staggered6x4, highLineRev, ["lines"]),
    ).toThrow(/layout|fork/iu);
  });
});

describe("Home for new and returning designers", () => {
  function renderHome() {
    return render(
      <StudioHost
        registry={studioRegistry}
        viewer={OWNER}
        persistence={createPreviewPersistence(OWNER, () => null)}
      />,
    );
  }

  const failedList = () =>
    Response.json(
      {
        error: {
          code: "internal_error",
          message: "Storage is busy.",
          path: null,
        },
      },
      { status: 500 },
    );

  /** Whether the first element comes before the second in the page. */
  function precedes(first: Element, second: Element) {
    return Boolean(
      first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
  }

  const templates = () => screen.getByRole("region", { name: "Templates" });
  const library = () => screen.getByText("Personal library");
  const savedGames = () => screen.getByRole("region", { name: "Saved games" });

  function expectSavedGamesFirst() {
    expect(precedes(savedGames(), library())).toBe(true);
    expect(precedes(library(), templates())).toBe(true);
    expect(
      screen.queryByText(/^No saved games yet\./u),
    ).not.toBeInTheDocument();
  }

  it("leads with templates and the tour for a confirmed empty library", async () => {
    createMockGamesServer([]);
    renderHome();
    expect(
      await screen.findByText(
        "No saved games yet. Start from a template, or watch the live tour.",
      ),
    ).toBeVisible();
    expect(screen.queryByRole("region", { name: "Saved games" })).toBeNull();
    expect(precedes(templates(), library())).toBe(true);
    expect(within(templates()).getAllByRole("button")).toHaveLength(8);
    const tour = screen.getByRole("button", { name: "Start live tour" });
    expect(templates()).not.toContainElement(tour);
    expect(precedes(templates(), tour)).toBe(true);
    expect(precedes(tour, library())).toBe(true);
    expect(
      screen.getAllByRole("link", { name: "Verify an archive offline" }),
    ).toHaveLength(1);
  });

  it("keeps saved games first while loading and after a failed first load", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([]);
    const first = deferred<Response>();
    server.setIntercept((op) =>
      op.type === "list" ? first.promise : undefined,
    );
    renderHome();
    expect(screen.getByText("Loading saved games…")).toBeInTheDocument();

    expectSavedGamesFirst();
    expect(screen.queryByLabelText("Search saved games")).toBeNull();

    await act(() => {
      first.settle(failedList());
      return Promise.resolve();
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your saved games didn’t load Nothing was changed. Check your connection and try again.",
    );
    expectSavedGamesFirst();
    expect(screen.queryByLabelText("Search saved games")).toBeNull();
    expect(screen.queryByText("Loading saved games…")).toBeNull();
    await expectCopiedDetails(user, "Storage is busy.");

    server.setIntercept(undefined);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(await screen.findByText(/^No saved games yet\./u)).toBeVisible();
    expect(precedes(templates(), library())).toBe(true);
  });

  it("keeps saved games first with active, filtered, unmatched and archived games", async () => {
    const user = userEvent.setup();
    createMockGamesServer([
      makeGame(GAME_1, "Orchard"),
      makeGame(GAME_2, "Solar"),
      makeGame(GAME_3, "Harbor", { archivedAt: 1_700_000_500 }),
    ]);
    renderHome();
    await screen.findByRole("button", { name: "Open Orchard" });
    expect(
      screen.getByText(
        "2 games · pick up where you left off, or start from a template.",
      ),
    ).toBeVisible();
    expectSavedGamesFirst();

    const search = screen.getByLabelText("Search saved games");
    await user.type(search, "Sol");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Open Orchard" })).toBeNull(),
    );
    expectSavedGamesFirst();
    await user.type(search, "zzz");
    expect(await screen.findByText("No matching saved games.")).toBeVisible();
    expectSavedGamesFirst();

    await user.clear(search);
    await user.click(screen.getByRole("button", { name: /^Archived/u }));
    await screen.findByText("Harbor");
    expectSavedGamesFirst();
  });

  it("keeps saved games first when every game is archived", async () => {
    createMockGamesServer([
      makeGame(GAME_1, "Harbor", { archivedAt: 1_700_000_500 }),
    ]);
    renderHome();
    expect(await screen.findByText("No active saved games.")).toBeVisible();
    expectSavedGamesFirst();
    expect(
      screen.getByText("Pick up where you left off, or start from a template."),
    ).toBeVisible();
  });

  it("shows a shared game above the templates of an empty library", async () => {
    window.history.replaceState(
      null,
      "",
      `/?studio-share=${GAME_1}&revision=${GAME_2}`,
    );
    const server = createMockGamesServer([]);
    server.setIntercept((op) =>
      op.type === "revision" ? failedList() : undefined,
    );
    renderHome();
    await screen.findByText(/^No saved games yet\./u);
    const shared = await screen.findByRole("button", { name: "Try again" });
    expect(precedes(shared, templates())).toBe(true);
    expect(precedes(templates(), library())).toBe(true);
  });

  it("leads with templates and focuses the heading after the last game is deleted", async () => {
    const user = userEvent.setup();
    createMockGamesServer([makeGame(GAME_1, "Orchard")]);
    renderHome();
    await user.click(
      await screen.findByRole("button", { name: "Actions for Orchard" }),
    );
    await user.click(screen.getByRole("button", { name: "Delete Orchard" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: /^Delete/u,
      }),
    );
    expect(await screen.findByText(/^No saved games yet\./u)).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Your games" })).toHaveFocus(),
    );
    expect(precedes(templates(), library())).toBe(true);
  });

  it("keeps the empty order through a failed refresh and recovers", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([
      withoutStudioDraft(GAME_3, "Old Archive", {
        archivedAt: 1_700_000_500,
      }),
    ]);
    // Confirmed empty at first, so the refresh after the restore is what fails.
    let lists = 0;
    server.setIntercept((op) => {
      if (op.type !== "list") return undefined;
      lists += 1;
      return lists === 1
        ? Response.json({
            games: [],
            next: null,
            counts: { active: 0, archived: 0 },
          })
        : failedList();
    });
    window.history.replaceState(null, "", `/?studio-draft=${GAME_3}`);
    renderHome();
    await screen.findByText(/^No saved games yet\./u);
    const card = await screen.findByRole("region", {
      name: "Archived saved game",
    });
    await user.click(within(card).getByRole("button", { name: "Restore" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your saved games didn’t load");
    expect(precedes(alert, templates())).toBe(true);
    expect(precedes(templates(), library())).toBe(true);
    expect(screen.queryByLabelText("Search saved games")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Active/u })).toBeNull();
    expect(screen.queryByText(/saved games\.$|archived games\.$/u)).toBeNull();

    server.setIntercept(undefined);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("button", { name: /^Active\s*1$/u }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expectSavedGamesFirst();
  });

  it("forgets the last count when the last game is deleted outside Home", async () => {
    const user = userEvent.setup();
    const server = createMockGamesServer([makeGame(GAME_1, "Orchard")]);
    renderHome();
    await user.click(
      await screen.findByRole("button", { name: "Open Orchard" }),
    );
    const home = await screen.findByRole("button", { name: /Studio home/u });

    server.games.delete(GAME_1);
    const list = deferred<Response>();
    server.setIntercept((op) =>
      op.type === "list" ? list.promise : undefined,
    );
    await user.click(home);
    await screen.findByText("Loading saved games…");
    expect(screen.queryByText(/^1 game /u)).toBeNull();

    const newGame = screen.getByRole("button", { name: "New game" });
    newGame.focus();
    await act(async () => {
      list.settle(
        Response.json({
          games: [],
          next: null,
          counts: { active: 0, archived: 0 },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(await screen.findByText(/^No saved games yet\./u)).toBeVisible();
    expect(newGame).toHaveFocus();
  });

  it("orders the heading by what each width shows", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(max-width: 760px)",
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
    }));
    createMockGamesServer([]);
    renderHome();
    const lead = await screen.findByText(/^No saved games yet\./u);
    expect(
      precedes(screen.getByRole("button", { name: "New game" }), lead),
    ).toBe(true);
  });
});
