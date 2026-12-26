import { Button } from "@slotbench/ui/button";
import { Segmented as SegmentedRadioGroup } from "@slotbench/ui/segmented";
import { useEffect, useId, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { useStudioSavedGameId } from "../stage-kit/saved-game-id";
import { FieldError } from "@slotbench/ui/field-error";
import { AssetStorage } from "./theme-kit-inspector";
import { showDraftEditToast } from "../stage-kit/draft-edit-toast";
import { AssetUpload } from "./asset-upload";
import { useStudioSelector, useStudioValue } from "../model/draft";
import type { StudioDraft } from "../model/draft";
import { draftDimensions } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { GameLogo, SymbolGlyph } from "../stage-kit/symbol-glyph";
import {
  artworkFits,
  badgeStyles,
  inkOn,
  normalizeHexColor,
  paletteKeys,
  paletteLabels,
  symbolFrames,
  themeKitCssVars,
  themePresetIds,
  themePresetLabels,
  themePresets,
  withThemeKit,
  withoutLogo,
} from "../model/theme-kit";
import type { ThemePalette, VisualThemeKit } from "../model/theme-kit";
import "../stage-kit/theme-kit.css";

type Draft = StudioDraft<LinesDraft>;
type PaletteKey = keyof ThemePalette;

const defaultThemeKit = themePresets["studio-slate"];

const title = (value: string) =>
  `${value.charAt(0).toUpperCase()}${value.slice(1)}`;

function changeThemeKit(change: (kit: VisualThemeKit) => VisualThemeKit) {
  return (value: LinesDraft) =>
    withThemeKit(value, change(value.themeKit ?? defaultThemeKit));
}

function PaletteField({
  draft,
  field,
  color,
  pending,
}: {
  draft: Draft;
  field: PaletteKey;
  color: string;
  pending: boolean;
}) {
  const label = paletteLabels[field];
  const pickerRef = useRef<HTMLInputElement>(null);
  const editRef = useRef<ReturnType<Draft["beginEdit"]> | null>(null);
  const [text, setText] = useState<string | null>(null);

  function finish() {
    editRef.current?.commit();
    editRef.current = null;
  }

  // Dragging in a color picker sends many input events. The native change
  // event marks the end, so one pick becomes one undo step.
  useEffect(() => {
    const picker = pickerRef.current;
    picker?.addEventListener("change", finish);
    return () => {
      picker?.removeEventListener("change", finish);
      finish();
    };
  }, []);

  function update(next: string) {
    if (draft.pending.get()) return;
    if (!editRef.current?.active())
      editRef.current = draft.beginEdit(`Change ${label.toLowerCase()} color`);
    editRef.current.update((value) => {
      const kit = value.themeKit ?? defaultThemeKit;
      return kit.palette[field] === next
        ? value
        : withThemeKit(value, {
            ...kit,
            presetId: "custom",
            palette: { ...kit.palette, [field]: next },
          });
    });
  }

  return (
    <div className="studio-theme-color" role="group" aria-label={label}>
      <label>
        Hex
        <input
          type="text"
          aria-label={`${label} hex`}
          aria-invalid={text !== null}
          value={text ?? color}
          maxLength={7}
          spellCheck={false}
          autoComplete="off"
          disabled={pending}
          onChange={(event) => {
            const input = event.currentTarget.value;
            const next = normalizeHexColor(input);
            setText(next ? null : input);
            if (next) {
              update(next);
              finish();
            }
          }}
          onBlur={() => setText(null)}
        />
      </label>
      <label>
        Color picker
        <input
          ref={pickerRef}
          type="color"
          aria-label={`${label} color`}
          value={color}
          disabled={pending}
          onChange={(event) => update(event.currentTarget.value)}
          onBlur={finish}
        />
      </label>
      {text !== null && (
        <FieldError>Enter # and six digits, such as #22e5ff.</FieldError>
      )}
    </div>
  );
}

function Choices<T extends string>({
  label,
  options,
  value,
  pending,
  onChange,
}: {
  label: string;
  options: readonly T[];
  value: T;
  pending: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <div className="studio-theme-choice">
      <span>{label}</span>
      <SegmentedRadioGroup
        ariaLabel={label}
        value={value}
        options={options.map((option) => ({
          value: option,
          label: title(option),
          disabled: pending,
        }))}
        onChange={(option) => {
          if (option !== value) onChange(option);
        }}
      />
    </div>
  );
}

function ThemePreview({
  value,
  kit,
}: {
  value: LinesDraft;
  kit: VisualThemeKit;
}) {
  const symbols = value.symbols.filter(({ enabled }) => enabled);
  const reels = Math.min(5, draftDimensions(value).reels);
  const cells = Array.from({ length: reels * 3 }, (_, index) => ({
    index,
    symbol: symbols[index % symbols.length],
    win: Math.floor(index / reels) === 1 && index % reels < 3,
  }));
  return (
    <div
      className="studio-theme-preview"
      role="img"
      aria-label={`${themePresetLabels[kit.presetId]} theme preview`}
      data-symbol-frame={kit.symbolFrame}
      data-badge-style={kit.badgeStyle}
      style={
        {
          ...themeKitCssVars(kit),
          "--theme-accent-ink": inkOn(kit.palette.accentColor),
          "--theme-feature-ink": inkOn(kit.palette.featureAccentColor),
        } as CSSProperties
      }
    >
      <div
        className="studio-theme-reels"
        style={{ "--grid-reels": reels } as CSSProperties}
      >
        {cells.map(({ index, symbol, win }) => (
          <span
            key={index}
            className="studio-theme-cell"
            data-win={win ? "true" : undefined}
          >
            {symbol && <SymbolGlyph symbol={symbol} />}
          </span>
        ))}
      </div>
      <div className="studio-theme-preview-meta">
        {kit.logoAssetId && <GameLogo assetId={kit.logoAssetId} />}
        <div className="studio-theme-badges">
          <span className="studio-theme-badge">Win 12.50×</span>
          <span className="studio-theme-badge" data-feature="true">
            Free Spins
          </span>
        </div>
      </div>
    </div>
  );
}

export function canResetTheme(kit: VisualThemeKit | undefined) {
  return (
    kit !== undefined &&
    JSON.stringify(withoutLogo(kit)) !== JSON.stringify(defaultThemeKit)
  );
}

export function resetTheme(draft: Draft) {
  const before = draft.revision.get();
  if (draft.pending.get() || !canResetTheme(before.value.themeKit)) return;
  draft.edit(
    "Reset to Studio Slate",
    changeThemeKit(({ logoAssetId }) => ({
      ...defaultThemeKit,
      ...(logoAssetId && { logoAssetId }),
    })),
  );
  showDraftEditToast(draft, before, "Theme reset to Studio Slate");
}

function PaletteSwatches({ palette }: { palette: ThemePalette }) {
  return (
    <span className="studio-theme-swatches" aria-hidden="true">
      {paletteKeys.map((key) => (
        <span key={key} style={{ background: palette[key] }} />
      ))}
    </span>
  );
}

export function ThemeKitPanel({ draft }: { draft: Draft }) {
  const value = useStudioSelector(draft.revision, (revision) => revision.value);
  const pending = useStudioValue(draft.pending);
  const kit = value.themeKit ?? defaultThemeKit;
  const { openInspector, closeInspector, stageId } = useStageInspector();
  const phone = usePhoneLayout();
  const gameId = useStudioSavedGameId();
  const colorsId = useId();
  const [selection, setSelection] = useState<PaletteKey | "logo" | "presets">(
    "accentColor",
  );

  function inspect(next: typeof selection) {
    setSelection(next);
    openInspector();
  }

  function edit(
    label: string,
    change: (kit: VisualThemeKit) => VisualThemeKit,
  ) {
    draft.edit(label, changeThemeKit(change));
  }

  // Frame, badge, and fit belong to a preset as much as its colors do.
  function customize(label: string, tokens: Partial<VisualThemeKit>) {
    edit(label, (current) => ({
      ...current,
      ...tokens,
      presetId: "custom",
    }));
  }

  function applyPreset(id: (typeof themePresetIds)[number]) {
    edit(`Use ${themePresetLabels[id]} theme`, (current) =>
      id === "custom"
        ? { ...current, presetId: "custom" }
        : {
            ...themePresets[id],
            ...(current.logoAssetId && { logoAssetId: current.logoAssetId }),
          },
    );
  }

  const presetOptions = themePresetIds.map((id) => (
    <Button
      key={id}
      type="button"
      variant="secondary"
      aria-pressed={kit.presetId === id}
      disabled={pending}
      onClick={() => {
        if (kit.presetId !== id) applyPreset(id);
        if (phone) closeInspector();
      }}
    >
      {themePresetLabels[id]}
      <PaletteSwatches
        palette={id === "custom" ? kit.palette : themePresets[id].palette}
      />
    </Button>
  ));

  const editor = (
    <div className="studio-theme-inspector">
      {selection === "presets" ? (
        <>
          <h2 className="ui-heading">Presets</h2>
          <div className="studio-theme-presets studio-theme-presets-sheet">
            {presetOptions}
          </div>
        </>
      ) : selection === "logo" ? (
        <>
          <h2 className="ui-heading">Game logo</h2>
          {kit.logoAssetId && (
            <div
              className="studio-theme-logo-preview"
              style={themeKitCssVars(kit)}
            >
              <GameLogo assetId={kit.logoAssetId} />
            </div>
          )}
          <AssetUpload
            draft={draft}
            label={kit.logoAssetId ? "Replace logo" : "Upload logo"}
            unsavedMessage="Save this game to upload a game logo."
            onUploaded={({ assetId }) =>
              edit("Upload game logo", (current) => ({
                ...current,
                logoAssetId: assetId,
              }))
            }
          />
          {kit.logoAssetId && (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => edit("Remove game logo", withoutLogo)}
            >
              Remove logo
            </Button>
          )}
          {gameId !== undefined && (
            <section
              className="studio-preview-line"
              aria-label="Artwork storage"
            >
              <h3 className="ui-eyebrow">Artwork storage</h3>
              <AssetStorage key={gameId} draft={draft} gameId={gameId} />
            </section>
          )}
        </>
      ) : (
        <>
          <div className="studio-theme-inspector-heading">
            <span
              className="studio-theme-swatch"
              style={{ background: kit.palette[selection] }}
            />
            <div>
              <h2 className="ui-heading">{paletteLabels[selection]}</h2>
              <span className="ui-label">
                {themePresetLabels[kit.presetId]}
              </span>
            </div>
          </div>
          <PaletteField
            key={selection}
            draft={draft}
            field={selection}
            color={kit.palette[selection]}
            pending={pending}
          />
          <p className="ui-label">Changing a color makes this theme Custom.</p>
        </>
      )}
      {!phone && <p className="ui-label">The theme never changes the math.</p>}
    </div>
  );

  return (
    <div
      className="studio-game-section studio-theme-panel"
      data-tour="theme-card"
    >
      {(phone || !stageId) && (
        <Button
          type="button"
          variant="secondary"
          className="studio-theme-reset"
          disabled={pending || !canResetTheme(value.themeKit)}
          onClick={() => resetTheme(draft)}
        >
          {phone ? "Reset" : "Reset to Studio Slate"}
        </Button>
      )}
      <ThemePreview value={value} kit={kit} />
      <div className="studio-theme-settings">
        <section className="studio-theme-preset-panel" aria-label="Presets">
          {phone ? (
            <button
              type="button"
              className="studio-game-detail-row"
              onClick={() => inspect("presets")}
            >
              <span>
                <b>{themePresetLabels[kit.presetId]}</b>
                <small>Preset</small>
              </span>
              <PaletteSwatches palette={kit.palette} />
              <span aria-hidden="true">›</span>
            </button>
          ) : (
            <div className="studio-theme-presets">{presetOptions}</div>
          )}
        </section>
        <section
          className="studio-theme-palette-panel"
          aria-labelledby={colorsId}
        >
          <h2 className="ui-heading studio-game-phone" id={colorsId}>
            Colors
          </h2>
          <div className="studio-theme-colors">
            {paletteKeys.map((key) => (
              <button
                key={key}
                type="button"
                className="studio-game-detail-row"
                aria-pressed={selection === key}
                onClick={() => inspect(key)}
              >
                <span
                  className="studio-theme-swatch"
                  style={{ background: kit.palette[key] }}
                />
                <span>{paletteLabels[key]}</span>
                <code>{kit.palette[key]}</code>
                <span className="studio-game-phone" aria-hidden="true">
                  ›
                </span>
              </button>
            ))}
          </div>
        </section>
        <section
          className="studio-theme-styles"
          aria-label="Symbols and badges"
        >
          <Choices
            label="Symbol frame"
            options={symbolFrames}
            value={kit.symbolFrame}
            pending={pending}
            onChange={(symbolFrame) =>
              customize("Change symbol frame", { symbolFrame })
            }
          />
          <Choices
            label="Badge style"
            options={badgeStyles}
            value={kit.badgeStyle}
            pending={pending}
            onChange={(badgeStyle) =>
              customize("Change badge style", { badgeStyle })
            }
          />
          <Choices
            label="Default artwork fit"
            options={artworkFits}
            value={kit.defaultArtworkFit}
            pending={pending}
            onChange={(defaultArtworkFit) =>
              customize("Change default artwork fit", { defaultArtworkFit })
            }
          />
        </section>
        <section className="studio-theme-logo-row" aria-label="Game logo">
          <button
            type="button"
            className="studio-game-detail-row"
            aria-pressed={selection === "logo"}
            onClick={() => inspect("logo")}
          >
            <span>Game logo</span>
            {kit.logoAssetId ? (
              <GameLogo assetId={kit.logoAssetId} />
            ) : (
              <small>No logo</small>
            )}
            <span aria-hidden="true">›</span>
          </button>
        </section>
      </div>
      {phone && <p className="ui-label">The theme never changes the math.</p>}
      {stageId ? (
        <StageInspector title="Inspector">{editor}</StageInspector>
      ) : (
        editor
      )}
    </div>
  );
}
