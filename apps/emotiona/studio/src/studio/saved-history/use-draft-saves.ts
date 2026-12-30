import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FormEvent } from "react";
import {
  GamesError,
  isGameArchivedError,
  isGameNotFoundError,
} from "../../games/client";
import { operationId } from "../../games/revision-client";
import type { Revision } from "../../games/revision-client";
import { useStudioValue } from "../../model/draft";
import type { StudioDraft } from "../../model/draft";
import type { LinesDraft } from "../../model/lines-draft";
import {
  extractDraftAssetIds,
  stripMissingAssetRefs,
} from "../../model/theme-kit";
import { useGameDeleted } from "../../runs/draft-runs";
import { copyReferencedAssetsOrStrip } from "../../stage-kit/asset-client";
import { DraftLayers } from "../../stage-kit/dismissal";
import { showUnfinished } from "@slotbench/ui/toast";
import type { PreviewHistoryProps } from "../host";
import {
  clearSavedDraftStorage,
  message,
  remembered,
  renaming,
  revisionPreference,
  trackRename,
} from "./helpers";
import type { Client } from "./helpers";

export function useDraftSaves({
  owner,
  client,
  draft,
  saved,
  name,
  attach,
  retitle,
  close,
  dirty,
  pending,
  history,
  show,
}: Pick<
  PreviewHistoryProps<LinesDraft>,
  "draft" | "saved" | "name" | "attach" | "retitle" | "close"
> & {
  owner: string;
  client: Client;
  show: boolean;
  dirty: boolean;
  pending: boolean;
  history: ReturnType<StudioDraft<LinesDraft>["history"]["get"]>;
}) {
  const [title, setTitle] = useState(name);
  const [revisions, setRevisions] = useState<Revision[]>([]);
  const [selected, setSelected] = useState(() =>
    saved ? remembered(revisionPreference(owner, saved.id)) : "",
  );
  const [comparison, setComparison] =
    useState<
      Pick<Awaited<ReturnType<Client["revision"]>>, "id" | "name" | "value">
    >();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [retryAttempt, setRetryAttempt] = useState(0);
  const [refusedValue, setRefusedValue] = useState<LinesDraft | null>(null);
  const [conflict, setConflict] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState<
    "archived" | "deleted" | null
  >(null);
  const savingHeld = useStudioValue(draft.savingHeld);
  const [renameOpen, setRenameOpen] = useState(false);
  const [archivePrompt, setArchivePrompt] = useState<{
    readonly dirty: boolean;
    readonly isPublic: boolean;
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const { dismissals } = use(DraftLayers);
  const latestDismissals = useRef<number | null>(dismissals);
  useLayoutEffect(() => {
    latestDismissals.current = dismissals;
    return () => {
      latestDismissals.current = null;
    };
  }, [dismissals]);
  /** Tells whether Back or Forward has moved on since this was called. */
  function watchDismissal() {
    const started = latestDismissals.current;
    return () => latestDismissals.current !== started;
  }
  /** Says what failed, in a toast if Back or Forward closed its dialog. */
  function watchFailure(action: string) {
    const movedOn = watchDismissal();
    return (reason: string, inDialog = false) => {
      // A toast says it, so the dialog and the game menu don't say it again.
      if (movedOn()) showUnfinished(action, reason);
      else if (inDialog) setDialogError(reason);
      else setError(reason);
    };
  }
  const gameId = saved?.id;
  const allocatedGameId = useRef<string | undefined>(undefined);
  const saveRetry = useRef<{
    id: string;
    title: string;
    gameId: string | undefined;
    version: number;
    value: LinesDraft;
  } | null>(null);
  const saveAsNewRetry = useRef<{
    id: string;
    title: string;
    gameId: string | undefined;
    value: LinesDraft;
    artworkCopied: boolean;
    artworkRemoved: boolean;
  } | null>(null);
  const lifecycleRetry = useRef<{ signature: string; key: string } | null>(
    null,
  );

  function stableLifecycleOpId(signature: string) {
    if (lifecycleRetry.current?.signature !== signature) {
      lifecycleRetry.current = { signature, key: operationId() };
    }
    return lifecycleRetry.current.key;
  }

  function clearLifecycleRetry(signature?: string) {
    if (!signature || lifecycleRetry.current?.signature === signature) {
      lifecycleRetry.current = null;
    }
  }

  function handleCrossTabLifecycleError(err: unknown): boolean {
    if (!gameId) return false;
    if (isGameArchivedError(err)) {
      saveRetry.current = null;
      setConflict(false);
      setRecoveryMode("archived");
      return true;
    }
    if (isGameNotFoundError(err)) {
      saveRetry.current = null;
      setConflict(false);
      setRecoveryMode("deleted");
      return true;
    }
    return false;
  }

  const reportDeleted = useGameDeleted();
  useEffect(() => {
    if (gameId && recoveryMode === "deleted") reportDeleted?.(gameId);
  }, [gameId, recoveryMode, reportDeleted]);

  useEffect(() => {
    setTitle(saved?.title ?? name);
  }, [saved?.title, name]);

  useEffect(() => {
    if (!gameId || recoveryMode === "deleted") return;
    const abort = new AbortController();
    void client.list(gameId, abort.signal).then(
      (rows) => {
        if (!abort.signal.aborted) setRevisions(rows);
      },
      (err: unknown) => {
        if (abort.signal.aborted) return;
        if (isGameNotFoundError(err)) {
          saveRetry.current = null;
          setConflict(false);
          setRecoveryMode("deleted");
        }
        setError(message(err));
      },
    );
    return () => abort.abort();
  }, [gameId, client, recoveryMode, show]);

  const inFlight = useRef<Promise<void> | null>(null);
  async function doWork(work: () => Promise<void>, isSave = work === save) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    const running = runWork(work, isSave);
    inFlight.current = running;
    await running;
    if (inFlight.current === running) inFlight.current = null;
  }

  function isPermanentSaveRefusal(err: unknown): err is GamesError {
    return (
      err instanceof GamesError &&
      err.status >= 400 &&
      err.status < 500 &&
      err.status !== 401 &&
      err.status !== 408 &&
      err.status !== 429 &&
      err.code !== "account_context_changed"
    );
  }

  async function runWork(work: () => Promise<void>, isSave: boolean) {
    const fail = watchFailure("Your last request");
    try {
      await work();
    } catch (err) {
      const lifecycleHandled = handleCrossTabLifecycleError(err);
      if (
        isSave &&
        isPermanentSaveRefusal(err) &&
        !lifecycleHandled &&
        err.code !== "game_revision_conflict"
      ) {
        setRetryAttempt(0);
        const detail = message(err);
        const suffix = detail.endsWith(".")
          ? " This version isn’t saved."
          : ". This version isn’t saved.";
        setError(`${detail}${suffix}`);
      } else {
        if (
          isSave &&
          !lifecycleHandled &&
          !(err instanceof GamesError && err.code === "game_revision_conflict")
        ) {
          setRetryAttempt((n) => n + 1);
        }
        // The header already says when a save needs another try.
        if (isSave) setError(message(err));
        else fail(message(err));
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function saveAttempt(attempt: {
    id: string;
    title: string;
    gameId: string | undefined;
    version: number;
    value: LinesDraft;
  }) {
    saveRetry.current = attempt;
    try {
      const id =
        attempt.gameId ?? (await client.create(attempt.title, attempt.id));
      allocatedGameId.current = id;
      attempt = { ...attempt, gameId: id };
      saveRetry.current = attempt;
      const version = await client.save(
        id,
        attempt.version,
        attempt.value,
        attempt.id,
      );
      draft.markSaved(attempt.value);
      // Saving never renames, and a rename may have landed meanwhile.
      attach(
        { id, title: attempt.title, value: attempt.value, version },
        { keepTitle: true },
      );
      allocatedGameId.current = undefined;
      saveRetry.current = null;
      setRefusedValue(null);
      setRecoveryMode(null);
      setStatus("Draft saved");
      return { id, version };
    } catch (err) {
      if (handleCrossTabLifecycleError(err)) {
        throw err;
      }
      if (isPermanentSaveRefusal(err)) {
        saveRetry.current = null;
        if (err.code === "game_revision_conflict") setConflict(true);
        else setRefusedValue(attempt.value);
      }
      throw err;
    }
  }

  async function save({ automatic = false }: { automatic?: boolean } = {}) {
    if (!automatic) setRefusedValue(null);
    draft.finishEdit();
    let nextGameId = gameId ?? allocatedGameId.current;
    let nextVersion = saved?.version ?? 0;
    const previous = saveRetry.current;
    const targetValue = draft.revision.get().value;
    if (previous && previous.value !== targetValue) {
      // Replay the pending operation first so a lost answer resolves
      // idempotently without a false conflict or marking newer edits saved.
      const resolved = await saveAttempt(previous);
      nextGameId = resolved.id;
      nextVersion = resolved.version;
      const currentValue = draft.revision.get().value;
      if (
        currentValue === previous.value ||
        (draft.savingHeld.get() && (automatic || currentValue !== targetValue))
      ) {
        setRetryAttempt(0);
        return;
      }
    }
    const value = draft.revision.get().value;
    const currentPrevious = saveRetry.current;
    const attempt =
      currentPrevious && currentPrevious.value === value
        ? currentPrevious
        : {
            id: operationId(),
            title: saved?.title ?? title.trim(),
            gameId: currentPrevious?.gameId ?? nextGameId,
            version: nextVersion,
            value,
          };
    await saveAttempt(attempt);
    setRetryAttempt(0);
  }

  async function saveEditsAsNewGame() {
    draft.finishEdit();
    const value = draft.revision.get().value;
    const baseTitle = (saved?.title ?? title).trim() || "Untitled";
    const copyTitle = baseTitle.endsWith(" (Copy)")
      ? baseTitle
      : `${baseTitle.slice(0, 73)} (Copy)`;
    let attempt = saveAsNewRetry.current ?? {
      id: operationId(),
      title: copyTitle,
      gameId: undefined,
      value,
      artworkCopied: false,
      artworkRemoved: false,
    };
    saveAsNewRetry.current = attempt;
    const newId =
      attempt.gameId ?? (await client.create(attempt.title, attempt.id));
    attempt = { ...attempt, gameId: newId };
    saveAsNewRetry.current = attempt;
    if (!attempt.artworkCopied) {
      const recovered = await copyReferencedAssetsOrStrip(
        saved?.id,
        newId,
        attempt.value,
      );
      const artworkRemoved = recovered !== attempt.value;
      let copied = recovered;
      if (artworkRemoved) {
        const kept = extractDraftAssetIds(recovered);
        const unchanged = draft.revision.get().value === attempt.value;
        draft.edit("Remove unavailable artwork", (value) =>
          stripMissingAssetRefs(value, kept),
        );
        if (unchanged) copied = draft.revision.get().value;
      }
      // The save below keeps one operation ID, so a retry must send this value.
      attempt = {
        ...attempt,
        value: copied,
        artworkCopied: true,
        artworkRemoved,
      };
      saveAsNewRetry.current = attempt;
    }
    const version = await client.save(newId, 0, attempt.value, attempt.id);
    draft.markSaved(attempt.value);
    attach({
      id: newId,
      title: attempt.title,
      value: attempt.value,
      version,
    });
    saveAsNewRetry.current = null;
    saveRetry.current = null;
    setRecoveryMode(null);
    setConflict(false);
    setRevisions([]);
    setSelected("");
    setComparison(undefined);
    setStatus(
      attempt.artworkRemoved
        ? "Saved as new game without artwork that could not be copied"
        : "Saved as new game",
    );
  }

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOnline = () => setRetryAttempt(0);
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, []);

  const autosave = useEffectEvent(() => {
    if (!busyRef.current) void doWork(() => save({ automatic: true }), true);
  });
  useEffect(() => {
    if (
      !gameId ||
      (!dirty && !saveRetry.current) ||
      pending ||
      conflict ||
      recoveryMode !== null ||
      archivePrompt !== null ||
      deleteOpen ||
      savingHeld ||
      (refusedValue !== null && refusedValue === draft.revision.get().value) ||
      busy
    )
      return;
    const delay =
      retryAttempt === 0
        ? 750
        : Math.min(30_000, 1_500 * 2 ** (retryAttempt - 1));
    const timer = window.setTimeout(autosave, delay);
    return () => window.clearTimeout(timer);
  }, [
    gameId,
    dirty,
    pending,
    conflict,
    recoveryMode,
    archivePrompt,
    deleteOpen,
    history,
    busy,
    savingHeld,
    retryAttempt,
    refusedValue,
    draft,
  ]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!conflict && recoveryMode === null && !pending) void doWork(save);
  }

  async function beginArchiveFlow() {
    if (!gameId || !saved || pending) return;
    draft.finishEdit();
    const movedOn = watchDismissal();
    const isDirtyNow = draft.dirty.get();
    await doWork(async () => {
      let detail;
      try {
        detail = await client.game(gameId);
      } catch (err) {
        if (handleCrossTabLifecycleError(err)) throw err;
        throw new Error(
          "Could not verify this game’s sharing status before archiving. Try again.",
          { cause: err },
        );
      }
      const isPublic =
        detail.access === "owner" && detail.visibility === "public";
      if (isDirtyNow || isPublic) {
        // Moving on cancels the question, also before it is asked.
        if (movedOn()) return;
        setDialogError("");
        setArchivePrompt({ dirty: isDirtyNow, isPublic });
        return;
      }
      const sig = `archive:${gameId}`;
      await client.setArchived(gameId, true, stableLifecycleOpId(sig));
      clearLifecycleRetry(sig);
      close();
    });
  }

  async function confirmArchive(saveFirst: boolean) {
    if (!gameId || !saved) return;
    if (busyRef.current) return;
    const fail = watchFailure("Archiving");
    busyRef.current = true;
    setBusy(true);
    setDialogError("");
    setError("");
    try {
      if (saveFirst) {
        draft.finishEdit();
        await save();
        if (draft.dirty.get() || draft.pending.get()) {
          fail(
            "Edits changed while saving. Save your latest changes before archiving.",
            true,
          );
          return;
        }
      }
      const sig = `archive:${gameId}`;
      await client.setArchived(gameId, true, stableLifecycleOpId(sig));
      clearLifecycleRetry(sig);
      setArchivePrompt(null);
      close();
    } catch (err) {
      if (
        handleCrossTabLifecycleError(err) ||
        (err instanceof GamesError && err.code === "game_revision_conflict")
      ) {
        setArchivePrompt(null);
        fail(message(err));
      } else {
        fail(message(err), true);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function confirmRename(nextTitle: string) {
    if (!gameId || !saved) return;
    if (busyRef.current || renaming.get().has(gameId)) return;
    const fail = watchFailure("Renaming");
    busyRef.current = true;
    setBusy(true);
    setDialogError("");
    setError("");
    try {
      const sig = `rename:${gameId}:${nextTitle}`;
      const receipt = await trackRename(gameId, () =>
        client.renameGame(gameId, nextTitle, stableLifecycleOpId(sig)),
      );
      clearLifecycleRetry(sig);
      retitle(gameId, receipt.title);
      setTitle(receipt.title);
      setRenameOpen(false);
      setStatus("Game renamed");
    } catch (err) {
      if (handleCrossTabLifecycleError(err)) {
        setRenameOpen(false);
        fail(message(err));
      } else {
        fail(message(err), true);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function confirmDelete() {
    if (!gameId) return;
    if (busyRef.current) return;
    const fail = watchFailure("Deleting");
    busyRef.current = true;
    setBusy(true);
    setDialogError("");
    setError("");
    try {
      const sig = `delete:${gameId}`;
      await client.deleteGame(gameId, stableLifecycleOpId(sig));
      clearLifecycleRetry(sig);
      clearSavedDraftStorage(owner, gameId);
      setDeleteOpen(false);
      close();
    } catch (err) {
      if (isGameNotFoundError(err)) {
        clearSavedDraftStorage(owner, gameId);
        setDeleteOpen(false);
        close();
      } else {
        fail(message(err), true);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return {
    title,
    setTitle,
    revisions,
    setRevisions,
    selected,
    setSelected,
    comparison,
    setComparison,
    error,
    setError,
    status,
    setStatus,
    busy,
    conflict,
    setConflict,
    recoveryMode,
    setRecoveryMode,
    handleCrossTabLifecycleError,
    renameOpen,
    setRenameOpen,
    archivePrompt,
    setArchivePrompt,
    deleteOpen,
    setDeleteOpen,
    dialogError,
    setDialogError,
    gameId,
    saveRetry,
    stableLifecycleOpId,
    clearLifecycleRetry,
    doWork,
    inFlight,
    save,
    saveEditsAsNewGame,
    submit,
    beginArchiveFlow,
    confirmArchive,
    confirmRename,
    confirmDelete,
  };
}
