import { Button } from "@slotbench/ui/button";
import { useEffect, useId, useRef, useState } from "react";
import type { DragEvent } from "react";
import { uploadGameAsset } from "../stage-kit/asset-client";
import type { GameAsset } from "../stage-kit/asset-client";
import { useStudioValue } from "../model/draft";
import type { StudioDraft } from "../model/draft";
import { useStudioSavedGameId } from "../stage-kit/saved-game-id";
import type { LinesDraft } from "../model/lines-draft";
import { assetMimeTypes } from "../model/theme-kit";
import "../stage-kit/theme-kit.css";

type Draft = StudioDraft<LinesDraft>;

/** Waits for unapplied form input, which an edit to the draft would discard. */
function whenSettled(draft: Draft, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (!draft.pending.get()) {
      resolve();
      return;
    }
    const stop = draft.pending.subscribe(() => {
      if (!draft.pending.get()) finish();
    });
    function finish() {
      stop();
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish);
  });
}

export function AssetUpload({
  draft,
  label,
  unsavedMessage,
  onUploaded,
}: {
  draft: Draft;
  label: string;
  unsavedMessage: string;
  onUploaded: (asset: GameAsset) => void;
}) {
  const gameId = useStudioSavedGameId();
  const pending = useStudioValue(draft.pending);
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadRef = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const hintId = useId();
  const disabled = gameId === undefined || pending || uploading;

  // An upload belongs to the game and the control that started it.
  useEffect(
    () => () => {
      uploadRef.current?.abort();
      uploadRef.current = null;
      setUploading(false);
    },
    [gameId],
  );

  async function upload(file: File) {
    if (gameId === undefined || uploadRef.current) return;
    const controller = new AbortController();
    uploadRef.current = controller;
    const { signal } = controller;
    setError("");
    setUploading(true);
    try {
      const asset = await uploadGameAsset(gameId, file, signal);
      await whenSettled(draft, signal);
      if (!signal.aborted) onUploaded(asset);
    } catch (cause) {
      if (signal.aborted) return;
      setError(
        cause instanceof Error ? cause.message : "Could not upload this image.",
      );
    } finally {
      if (uploadRef.current === controller) {
        uploadRef.current = null;
        setUploading(false);
      }
    }
  }

  function drop(event: DragEvent) {
    // Prevent the browser from opening the dropped file in every state.
    event.preventDefault();
    setOver(false);
    const file = event.dataTransfer.files[0];
    if (file && !disabled) void upload(file);
  }

  return (
    <div className="studio-asset-upload">
      <div
        className="studio-asset-drop"
        data-over={over && !disabled ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={drop}
      >
        <Button
          type="button"
          variant="secondary"
          wrap
          disabled={disabled}
          aria-describedby={hintId}
          onClick={() => inputRef.current?.click()}
        >
          {label}
        </Button>
        <small id={hintId}>
          {gameId === undefined
            ? unsavedMessage
            : "Or drop an image here. PNG, WebP, or SVG, up to 256 KiB and 1024 × 1024 px."}
        </small>
        <input
          ref={inputRef}
          type="file"
          hidden
          aria-label={`${label} file`}
          accept={assetMimeTypes.join(",")}
          disabled={disabled}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // Clearing the input lets the same file be chosen again.
            event.currentTarget.value = "";
            if (file) void upload(file);
          }}
        />
      </div>
      {uploading && (
        <div className="studio-asset-progress" role="status">
          <progress aria-label="Upload progress" /> Uploading…
        </div>
      )}
      {error && (
        <p className="studio-asset-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
