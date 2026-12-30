import { Button, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import type { StudioDocument } from "mechanaria-studio-editing/document";
import { Icon } from "mechanaria-studio-parts/icon";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect } from "react";
import type { Ref } from "react";
import { flushSync } from "react-dom";

const textInputTypes = new Set([
  "email",
  "number",
  "password",
  "search",
  "tel",
  "text",
  "url",
]);

function hasTextDraft(target: EventTarget | null) {
  if (target instanceof HTMLInputElement && textInputTypes.has(target.type)) {
    return (
      !target.readOnly &&
      (target.validity.badInput || target.value !== target.defaultValue)
    );
  }
  return (
    target instanceof HTMLTextAreaElement &&
    !target.readOnly &&
    target.value !== target.defaultValue
  );
}

function canSave({ file, reloading }: ReturnType<StudioDocument["read"]>) {
  return !reloading && (file === "unsaved" || file === "failed");
}

function saveFile(file: StudioDocument) {
  if (canSave(file.read())) void file.save();
}

function applyFocusedEdit() {
  const field = document.activeElement;
  if (
    !(field instanceof HTMLElement) ||
    !(field.matches("input, textarea, select") || field.isContentEditable)
  )
    return;
  const selection =
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
      ? {
          start: field.selectionStart,
          end: field.selectionEnd,
          direction: field.selectionDirection,
        }
      : undefined;
  flushSync(() => field.blur());
  field.focus({ preventScroll: true });
  if (
    selection?.start != null &&
    selection.end != null &&
    (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
  ) {
    field.setSelectionRange(
      selection.start,
      selection.end,
      selection.direction ?? undefined,
    );
  }
}

export function useFileShortcuts(file: StudioDocument | undefined) {
  useEffect(() => {
    /** What Ctrl+S asked to save while another save ran. A later edit was not asked for. */
    let askedFor: ReturnType<StudioDocument["read"]>["game"] | undefined;
    let wasSaving = file?.read().file === "saving";
    const usesShortcut = (event: KeyboardEvent) =>
      event.ctrlKey !== event.metaKey && !event.altKey;
    const save = (event: KeyboardEvent) => {
      if (
        !usesShortcut(event) ||
        event.shiftKey ||
        event.key.toLowerCase() !== "s"
      )
        return;
      event.preventDefault();
      if (file && !event.repeat && !event.isComposing) {
        applyFocusedEdit();
        const state = file.read();
        if (!state.reloading && state.file === "saving") {
          askedFor = state.game;
        } else {
          askedFor = undefined;
          saveFile(file);
        }
      }
    };
    const undo = (event: KeyboardEvent) => {
      if (
        !file ||
        !usesShortcut(event) ||
        event.key.toLowerCase() !== "z" ||
        event.defaultPrevented ||
        event.isComposing ||
        hasTextDraft(event.target)
      )
        return;
      event.preventDefault();
      if (event.shiftKey) file.redo();
      else file.undo();
    };

    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    const updateWarning = () => {
      if (!file) return;
      const state = file.read();
      if (state.file === "saved")
        window.removeEventListener("beforeunload", warn);
      else window.addEventListener("beforeunload", warn);
      if (wasSaving && state.file !== "saving") {
        const isAsked = askedFor === state.game;
        askedFor = undefined;
        if (isAsked && !state.reloading && state.file === "unsaved") {
          void file.save();
        }
      }
      wasSaving = state.file === "saving";
    };
    if (file) updateWarning();
    const unsubscribe = file?.subscribe(updateWarning);
    window.addEventListener("keydown", save, true);
    window.addEventListener("keydown", undo);
    return () => {
      askedFor = undefined;
      unsubscribe?.();
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("keydown", undo);
      window.removeEventListener("keydown", save, true);
    };
  }, [file]);
}

export function FileStatus({ file }: { readonly file: StudioDocument }) {
  const saved = useReadable(file).file === "saved";
  return (
    <Chip
      className="studio-file-status"
      role="status"
      variant={saved ? "neutral" : "attention"}
    >
      {saved ? "Saved" : "Unsaved changes"}
    </Chip>
  );
}

export function SaveControls({
  file,
  saveButton,
}: {
  readonly file: StudioDocument;
  readonly saveButton: Ref<HTMLButtonElement>;
}) {
  const state = useReadable(file);
  const { canUndo, canRedo } = state;
  return (
    <div className="studio-save-controls">
      <IconButton
        type="button"
        size="small"
        label="Undo"
        title="Undo (Ctrl+Z or ⌘Z)"
        aria-keyshortcuts="Control+Z Meta+Z"
        aria-disabled={!canUndo}
        onClick={() => {
          if (canUndo) file.undo();
        }}
      >
        <Icon name="undo" />
      </IconButton>
      <IconButton
        type="button"
        size="small"
        label="Redo"
        title="Redo (Ctrl+Shift+Z or ⌘⇧Z)"
        aria-keyshortcuts="Control+Shift+Z Meta+Shift+Z"
        aria-disabled={!canRedo}
        onClick={() => {
          if (canRedo) file.redo();
        }}
      >
        <Icon name="redo" />
      </IconButton>
      <Button
        type="button"
        size="small"
        variant="secondary"
        ref={saveButton}
        title="Save (Ctrl+S or ⌘S)"
        aria-keyshortcuts="Control+S Meta+S"
        aria-busy={state.file === "saving"}
        aria-disabled={!canSave(state)}
        onClick={() => saveFile(file)}
      >
        Save
      </Button>
    </div>
  );
}
