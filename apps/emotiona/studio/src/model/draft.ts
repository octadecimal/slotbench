import { useSyncExternalStore } from "react";
import type { Stage } from "./registry";

export function signal<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set(this: void, next: T) {
      if (Object.is(value, next)) return;
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

interface Signal<T> {
  get: () => T;
  subscribe: (listener: () => void) => () => void;
}

export function useStudioValue<T>(source: Signal<T>): T {
  return useSyncExternalStore(source.subscribe, source.get);
}

export function useStudioSelector<T, Value>(
  source: Signal<T>,
  select: (value: T) => Value,
): Value {
  return useSyncExternalStore(source.subscribe, () => select(source.get()));
}

export interface StudioSelection {
  readonly kind: string;
  readonly id: string;
}

export interface PendingEditApply {
  readonly label: string;
  readonly disabled?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly run: () => boolean;
}

export interface PendingEditRegistration {
  readonly stage: Stage;
  readonly name: string;
  readonly apply?: PendingEditApply | undefined;
  readonly discard: {
    readonly label: string;
    readonly run: () => void;
  };
  readonly section?: string | undefined;
  readonly inInspector?: boolean | undefined;
  readonly reveal?: (() => void) | undefined;
  readonly focusOnResolve?:
    ((inspectorRoot: HTMLElement) => HTMLElement | null) | undefined;
}

interface Revision<Draft> {
  readonly id: number;
  readonly label: string;
  readonly value: Draft;
  readonly before: Draft;
}

/** Why a saved game waits for the person's own Save. */
type HoldReason = "conflict" | "replaced";

export function createStudioDraft<Draft>(
  initial: Draft,
  decode: (input: unknown) => Draft,
  initialMode: string,
  /** `unsaved` starts it with work to lose, before any edit. */
  { unsaved = false }: { readonly unsaved?: boolean } = {},
) {
  const startingRevision: Revision<Draft> = {
    id: 0,
    label: "Opened draft",
    value: initial,
    before: initial,
  };
  const revision = signal(startingRevision);
  const history = signal<{
    readonly labels: readonly string[];
    readonly position: number;
  }>({
    labels: [startingRevision.label],
    position: 0,
  });
  const dirty = signal(unsaved);
  const pending = signal(false);
  const pendingEdit = signal<PendingEditRegistration | undefined>(undefined);
  let pendingEditor: Stage | undefined;
  let discardInput: (() => void) | undefined;
  const estimatesStale = signal(false);
  const selection = signal<StudioSelection | null>(null);
  const mode = signal(initialMode);
  let estimatedRevision: Revision<Draft> | undefined;
  let savedValue = unsaved ? undefined : initial;
  let revisions = [startingRevision];
  let position = 0;
  let nextId = 1;
  let finishEdit: (() => void) | undefined;
  const savingHeld = signal<HoldReason | null>(null);
  /** Unsaved replacements of the whole game. */
  const replacements = new Set<Revision<Draft>>();
  /** The saved game is another tab's, wherever this draft's history stands. */
  let conflicted = false;

  /** Compares the draft with the saved game. A replacement counts once past. */
  function updateSaving() {
    const unsaved = revision.get().value !== savedValue;
    const replaced = revisions
      .slice(0, position + 1)
      .some((entry) => replacements.has(entry));
    savingHeld.set(
      !unsaved ? null : replaced ? "replaced" : conflicted ? "conflict" : null,
    );
    dirty.set(unsaved);
  }

  function show(next: Revision<Draft>) {
    revision.set(next);
    updateSaving();
    estimatesStale.set(
      estimatedRevision !== undefined && next !== estimatedRevision,
    );
  }

  function publishHistory() {
    history.set({ labels: revisions.map((entry) => entry.label), position });
  }

  function setPending(value: boolean, editor?: Stage, discard?: () => void) {
    pendingEditor = value ? editor : undefined;
    discardInput = value ? discard : undefined;
    pendingEdit.set(undefined);
    pending.set(value);
  }

  function setPendingEdit(registration: PendingEditRegistration | undefined) {
    if (!registration) {
      setPending(false);
      return;
    }
    pendingEditor = registration.stage;
    discardInput = registration.discard.run;
    pendingEdit.set(registration);
    pending.set(true);
  }

  function beginEdit(label: string) {
    finishEdit?.();
    const before = revision.get();
    function complete(commit: boolean) {
      if (finishEdit !== commitEdit) return;
      finishEdit = undefined;
      const after = revision.get();
      if (!commit) {
        show(before);
      } else if (after !== before) {
        revisions = [...revisions.slice(0, position + 1), after];
        position += 1;
        publishHistory();
      }
    }
    const commitEdit = () => complete(true);
    finishEdit = commitEdit;
    return {
      active: () => finishEdit === commitEdit,
      update(change: (value: Draft) => unknown) {
        if (finishEdit !== commitEdit) return;
        const current = revision.get();
        const input = change(current.value);
        if (input === current.value) return;
        if (input === before.value) {
          show(before);
          return;
        }
        show({
          id: nextId++,
          label,
          before: before.value,
          value: decode(input),
        });
      },
      commit: commitEdit,
      cancel: () => complete(false),
    };
  }

  return {
    revision: revision as Signal<Revision<Draft>>,
    history: history as Signal<ReturnType<typeof history.get>>,
    dirty: dirty as Signal<boolean>,
    pending: pending as Signal<boolean>,
    pendingEdit: pendingEdit as Signal<PendingEditRegistration | undefined>,
    pendingEditor: () => pendingEditor,
    ownsPending: (discard: () => void) => discardInput === discard,
    setPending,
    setPendingEdit,
    discardPending() {
      finishEdit?.();
      discardInput?.();
      setPending(false);
    },
    estimatesStale: estimatesStale as Signal<boolean>,
    selection: selection as Signal<StudioSelection | null>,
    mode: mode as Signal<string>,
    select: selection.set,
    setMode: mode.set,
    beginEdit,
    finishEdit: () => finishEdit?.(),
    /** Set while only the person's own Save may save the draft. */
    savingHeld: savingHeld as Signal<HoldReason | null>,
    /**
     * Stops automatic saving until the person saves. "replaced" covers the
     * latest change and those after it, "conflict" the whole draft.
     */
    holdSaving(why: HoldReason) {
      if (why === "conflict") conflicted = true;
      else replacements.add(revision.get());
      updateSaving();
    },
    markSaved(value: Draft) {
      savedValue = value;
      conflicted = false;
      // A save that began before a replacement doesn't cover it.
      const saved = revisions.findIndex((entry) => entry.value === value);
      if (saved >= 0) {
        for (const entry of [...replacements]) {
          const index = revisions.indexOf(entry);
          if (index < 0 || saved >= index) replacements.delete(entry);
        }
      }
      updateSaving();
    },
    edit(label: string, change: (value: Draft) => unknown) {
      const transaction = beginEdit(label);
      try {
        transaction.update(change);
        transaction.commit();
      } catch (error) {
        transaction.cancel();
        throw error;
      }
    },
    undo(this: void) {
      finishEdit?.();
      const previous = revisions[position - 1];
      if (!previous) return;
      position -= 1;
      show(previous);
      publishHistory();
    },
    redo(this: void) {
      finishEdit?.();
      const next = revisions[position + 1];
      if (!next) return;
      position += 1;
      show(next);
      publishHistory();
    },
    recordEstimate(estimated: Revision<Draft>) {
      estimatedRevision = estimated;
      estimatesStale.set(estimated !== revision.get());
    },
  };
}

export type StudioDraft<Draft> = ReturnType<typeof createStudioDraft<Draft>>;

export function createPendingBuffer<Draft, State>() {
  const stores = new WeakMap<
    StudioDraft<Draft>,
    {
      readonly state: ReturnType<typeof signal<State | undefined>>;
      readonly discard: () => void;
    }
  >();
  return (draft: StudioDraft<Draft>) => {
    const existing = stores.get(draft);
    if (existing) return existing;
    const state = signal<State | undefined>(undefined);
    function discard() {
      state.set(undefined);
    }
    draft.revision.subscribe(() => {
      discard();
      if (draft.ownsPending(discard)) draft.setPending(false);
    });
    const entry = { state, discard };
    stores.set(draft, entry);
    return entry;
  };
}
