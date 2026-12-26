import { Button } from "@slotbench/ui/button";
import { useEffect, useState } from "react";
import { deleteGameAsset, listGameAssets } from "../stage-kit/asset-client";
import type { GameAssetList, StoredGameAsset } from "../stage-kit/asset-client";
import { useStudioSelector, useStudioValue } from "../model/draft";
import type { StudioDraft } from "../model/draft";
import { ConfirmDialog } from "../stage-kit/draft-confirm-dialog";
import type { LinesDraft } from "../model/lines-draft";
import { assetFormatLabels, extractDraftAssetIds } from "../model/theme-kit";
import "../stage-kit/theme-kit.css";

type Draft = StudioDraft<LinesDraft>;

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Could not finish the artwork request.";
}

function mebibytes(bytes: number) {
  const value = bytes / (1024 * 1024);
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function assetLabel({ mimeType, width, height, assetId }: StoredGameAsset) {
  return `${assetFormatLabels[mimeType]} ${width} × ${height}, ${assetId.slice(0, 8)}`;
}

export function AssetStorage({
  draft,
  gameId,
}: {
  draft: Draft;
  gameId: string;
}) {
  const value = useStudioSelector(draft.revision, (revision) => revision.value);
  const dirty = useStudioValue(draft.dirty);
  const [stored, setStored] = useState<GameAssetList>();
  const [request, setRequest] = useState(0);
  const [deleting, setDeleting] = useState("");
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState<StoredGameAsset>();
  const referenced = extractDraftAssetIds(value);

  // Use is judged against the saved draft, so reload once each save lands.
  // Unsaved edits never hold back or cancel a reload.
  const [wasDirty, setWasDirty] = useState(dirty);
  if (dirty !== wasDirty) {
    setWasDirty(dirty);
    if (!dirty) setRequest((current) => current + 1);
  }
  useEffect(() => {
    const abort = new AbortController();
    listGameAssets(gameId, abort.signal).then(setStored, (cause: unknown) => {
      if (!abort.signal.aborted) setError(errorMessage(cause));
    });
    return () => abort.abort();
  }, [gameId, request]);

  async function remove(asset: StoredGameAsset) {
    setDeleting(asset.assetId);
    setError("");
    try {
      await deleteGameAsset(gameId, asset.assetId);
      setConfirm(undefined);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDeleting("");
      setRequest((current) => current + 1);
    }
  }

  // The draft in this tab can use artwork that has not been saved yet.
  const unused =
    stored?.assets.filter(
      ({ assetId, inUse }) => !inUse && !referenced.has(assetId),
    ) ?? [];

  return (
    <>
      {stored && (
        <div className="studio-theme-usage">
          <span>
            {stored.gameCount} / {stored.limits.maxGameAssets} assets ·{" "}
            {mebibytes(stored.gameBytes)} /{" "}
            {mebibytes(stored.limits.maxGameAssetBytes)} MiB
          </span>
          <progress
            aria-label="Artwork storage used"
            max={stored.limits.maxGameAssetBytes}
            value={stored.gameBytes}
          />
        </div>
      )}
      {!stored && !error && (
        <p className="studio-symbol-note" role="status">
          Loading artwork storage…
        </p>
      )}
      {error && !confirm && (
        <>
          <p className="studio-asset-error" role="alert">
            {error}
          </p>
          <Button
            type="button"
            variant="secondary"
            wrap
            onClick={() => {
              setError("");
              setRequest((current) => current + 1);
            }}
          >
            Refresh artwork storage
          </Button>
        </>
      )}
      {stored && unused.length === 0 && (
        <p className="studio-symbol-note">No unused artwork.</p>
      )}
      {unused.length > 0 && (
        <>
          <p className="studio-symbol-note">
            Deleting artwork is permanent. Undo cannot bring the file back.
          </p>
          <ul className="studio-theme-assets" aria-label="Unused artwork">
            {unused.map((asset) => (
              <li key={asset.assetId}>
                <img src={asset.url} alt="" loading="lazy" decoding="async" />
                <small>{assetLabel(asset)}</small>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  aria-label={`Delete unused asset ${assetLabel(asset)}`}
                  disabled={deleting !== ""}
                  onClick={() => {
                    setError("");
                    setConfirm(asset);
                  }}
                >
                  {deleting === asset.assetId
                    ? "Deleting…"
                    : "Delete unused asset"}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <ConfirmDialog
        open={confirm !== undefined}
        title="Delete unused artwork?"
        description="Deleting artwork is permanent. Undo cannot bring the file back."
        confirmLabel="Delete artwork"
        pending={deleting !== ""}
        error={error || undefined}
        onConfirm={() => {
          if (
            confirm &&
            !deleting &&
            unused.some(({ assetId }) => assetId === confirm.assetId)
          ) {
            void remove(confirm);
          } else {
            setConfirm(undefined);
          }
        }}
        onCancel={() => setConfirm(undefined)}
      />
    </>
  );
}
