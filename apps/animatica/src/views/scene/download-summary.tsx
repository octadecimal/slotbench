import type {
  DocumentSizes,
  ElementSizeEntry,
} from "@slotbench/animatica-document";
import type { RefObject } from "react";
import { StudioIcon } from "../../icons.tsx";
import type { SceneAnalysis, SceneItem } from "../../scene-model.ts";
import { clipKindMeta } from "./clip-list.tsx";
import {
  barSegments,
  formatKb,
  formatMb,
  formatOverBudget,
} from "./format-sizes.ts";

export function SceneDownloadSummary({
  sizes,
  analysis,
  hasRigs,
  downloadSectionRef,
}: {
  readonly sizes: DocumentSizes;
  readonly analysis: SceneAnalysis;
  readonly hasRigs: boolean;
  readonly downloadSectionRef: RefObject<HTMLElement | null>;
}) {
  const { artPct, clientPct, aniPct } = barSegments(sizes);
  const totalText =
    sizes.totalBytes === "not-known"
      ? `at least ${formatMb(sizes.knownTotalBytes)}`
      : formatMb(sizes.totalBytes);
  const topClips = [...sizes.clips]
    .sort((a, b) => {
      const av = a.bytes === "not-known" ? -1 : a.bytes;
      const bv = b.bytes === "not-known" ? -1 : b.bytes;
      return bv - av;
    })
    .slice(0, 4);
  const showLargestParts =
    topClips.length > 0 || sizes.rigsBytes !== 0 || hasRigs;

  return (
    <>
      <section className="panel-sec" ref={downloadSectionRef}>
        <div className="panel-sec-h">
          <h3>Game download</h3>
          <span className="spacer" />
          <b>
            {totalText} of {formatMb(sizes.budgetBytes)} MB
          </b>
        </div>
        <div
          className="bar"
          style={{ height: 12, marginBottom: 8 }}
          aria-hidden="true"
        >
          <i className="b-art" style={{ width: `${artPct.toFixed(2)}%` }} />
          <i className="b-ply" style={{ width: `${clientPct.toFixed(2)}%` }} />
          <i className="b-ani" style={{ width: `${aniPct.toFixed(2)}%` }} />
        </div>
        {sizes.overBudgetBytes > 0 ? (
          <div className="warnbox" style={{ marginBottom: 8 }}>
            <b>{formatOverBudget(sizes.overBudgetBytes)} over the budget.</b>{" "}
            The game still works. It only takes longer to load.
          </div>
        ) : null}
        <div className="kv">
          <span>
            <i className="sw b-art" aria-hidden="true" />
            Artwork, from Scenaria
          </span>
          <b>
            {sizes.artworkBytes === "not-known"
              ? "not known"
              : `${formatMb(sizes.artworkBytes)} MB`}
          </b>
        </div>
        <div className="kv">
          <span>
            <i className="sw b-ply" aria-hidden="true" />
            Game code and player
          </span>
          <b>
            {sizes.clientBytes === "not-known"
              ? "not known yet"
              : formatKb(sizes.clientBytes)}
          </b>
        </div>
        <div className="kv">
          <span>
            <i className="sw b-ani" aria-hidden="true" />
            Animation
          </span>
          <b>
            {sizes.animationBytes === "not-known"
              ? "not known"
              : formatKb(sizes.animationBytes)}
          </b>
        </div>
        <p className="panel-note" style={{ marginTop: 4 }}>
          Sounds are not counted here.
          {sizes.totalBytes !== "not-known"
            ? ` About ${(sizes.totalBytes / 1_250_000).toFixed(1)} s to load at 10 Mb/s.`
            : sizes.incompleteReasons.length > 0
              ? ` ${sizes.incompleteReasons.join(" ")}`
              : ""}
        </p>
      </section>

      {showLargestParts ? (
        <section className="panel-sec">
          <div className="panel-sec-h">
            <h3>Largest animation parts</h3>
          </div>
          {topClips.map((entry) => {
            const ownerName =
              analysis.itemByKey(entry.targetKey)?.name ?? entry.targetKey;
            const meta = clipKindMeta(entry.kind);
            const label = `${ownerName} · ${entry.name}`;
            return (
              <div className="kv" key={entry.clipId}>
                <span title={label}>
                  <StudioIcon name={meta.icon} className="ic" />
                  <span className="kv-name">{label}</span>
                </span>
                <b>
                  {entry.bytes === "not-known"
                    ? "not known"
                    : formatKb(entry.bytes)}
                </b>
              </div>
            );
          })}
          {sizes.rigsBytes !== 0 || hasRigs ? (
            <div className="kv">
              <span>
                <StudioIcon name="bones" className="ic" />
                Bending meshes, all pictures
              </span>
              <b>
                {sizes.rigsBytes === "not-known"
                  ? "not known"
                  : formatKb(sizes.rigsBytes)}
              </b>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

export function ElementDownloadSummary({
  selectedItem,
  elSizes,
  motionPlayerBytes,
}: {
  readonly selectedItem: Pick<SceneItem, "target">;
  readonly elSizes: ElementSizeEntry;
  readonly motionPlayerBytes: number | "not-known";
}) {
  return (
    <section className="panel-sec">
      <div className="panel-sec-h">
        <h3>Adds to the download</h3>
        <span className="spacer" />
        <b>
          {elSizes.totalBytes === "not-known"
            ? "not known"
            : formatKb(elSizes.totalBytes)}
        </b>
      </div>
      {elSizes.hasRig ? (
        <div className="kv">
          <span>
            {elSizes.hasExtraRigPictures
              ? "The bending picture and its extra pictures, downloaded once"
              : "Bending mesh, sent once"}
          </span>
          <b>
            {elSizes.meshBytes === "not-known"
              ? "not known"
              : elSizes.meshBytes > 0
                ? formatKb(elSizes.meshBytes)
                : "none yet"}
          </b>
        </div>
      ) : null}
      <div className="kv">
        <span>
          {elSizes.clipCount.toString()}{" "}
          {elSizes.clipCount === 1 ? "clip" : "clips"}
        </span>
        <b>
          {elSizes.clipsBytes === "not-known"
            ? "not known"
            : formatKb(elSizes.clipsBytes)}
        </b>
      </div>
      {elSizes.hasSharedPicture ? (
        <p className="panel-note" style={{ marginTop: 4 }}>
          Some pictures are shared with other clips, so they aren’t counted in
          each clip’s row.
        </p>
      ) : elSizes.hasRig &&
        (elSizes.meshBytes === "not-known" || elSizes.meshBytes > 0) ? (
        // Unseen until the mesh has a number, so nothing below it moves then.
        <p
          className="panel-note"
          style={{
            marginTop: 4,
            visibility:
              elSizes.meshBytes === "not-known" ? "hidden" : undefined,
          }}
        >
          The mesh is already paid for.
        </p>
      ) : selectedItem.target.kind === "scene" ? (
        <p className="panel-note" style={{ marginTop: 4 }}>
          Frames clips are the costly ones here. Effects and sequences add
          almost nothing.
        </p>
      ) : null}
      {elSizes.soleAnimation && motionPlayerBytes !== "not-known" ? (
        <p className="panel-note" style={{ marginTop: 4 }}>
          Without it, the game wouldn't need the animation player either:{" "}
          {formatKb(motionPlayerBytes)} less.
        </p>
      ) : null}
    </section>
  );
}
