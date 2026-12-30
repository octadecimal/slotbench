import {
  buildEffectFromBase,
  changeEffectPlace,
  changeEffectSprite,
  colorName,
  createEffectBase,
  EFFECT_COLORS,
  effectUsesAppearsAt,
  formatHexColor,
  parseHexColor,
  readEffectControls,
  repeatingFramesClips,
  type EffectBase,
  type EffectControlValues,
} from "@slotbench/animatica-document";
import {
  type LiveEffect,
  type ParticleRecipe,
  type Place,
} from "@slotbench/motion";
import { Button, IconButton } from "@slotbench/ui/button";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { StudioIcon } from "../../icons.tsx";
import { useStudio } from "../../studio-context.tsx";
import { formatClipRowKb } from "./format-sizes.ts";
import { useSliderGesture } from "./use-slider-gesture.ts";

function placeToValue(place: Place): string {
  switch (place.kind) {
    case "screen":
      return "screen";
    case "game":
      return "game";
    case "element":
      return `element:${place.id}`;
    case "reel":
      return `reel:${place.column.toString()},${place.row.toString()}`;
  }
}

function valueToPlace(value: string): Place | undefined {
  if (value === "screen") return { kind: "screen" };
  if (value === "game") return { kind: "game" };
  if (value.startsWith("element:")) {
    return { kind: "element", id: value.slice("element:".length) };
  }
  if (value.startsWith("reel:")) {
    const [colStr, rowStr] = value.slice("reel:".length).split(",");
    const column = Number(colStr);
    const row = Number(rowStr);
    if (Number.isInteger(column) && Number.isInteger(row)) {
      return { kind: "reel", column, row };
    }
  }
  return undefined;
}

function EffectSlider({
  id,
  label,
  value,
  min,
  max,
  step,
  unit,
  display,
  stretchRange = true,
  disabledReason,
  onChange,
  onPointerDown,
  onPointerUp,
  onLostPointerCapture,
  onKeyDown,
  onKeyUp,
  onBlur,
}: {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly unit: string;
  readonly display?: string;
  readonly stretchRange?: boolean;
  readonly disabledReason?: string | undefined;
  readonly onChange: (next: number) => boolean;
  readonly onPointerDown: (e: ReactPointerEvent<HTMLInputElement>) => void;
  readonly onPointerUp: (e: ReactPointerEvent<HTMLInputElement>) => void;
  readonly onLostPointerCapture: (
    e: ReactPointerEvent<HTMLInputElement>,
  ) => void;
  readonly onKeyDown: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onKeyUp: (e: ReactKeyboardEvent<HTMLInputElement>) => void;
  readonly onBlur: () => void;
}) {
  const [seenRange, setSeenRange] = useState<{ min: number; max: number }>({
    min: Math.min(min, value),
    max: Math.max(max, value),
  });
  const effectiveMin = stretchRange
    ? Math.min(min, seenRange.min, value)
    : Math.min(min, value);
  const effectiveMax = stretchRange
    ? Math.max(max, seenRange.max, value)
    : Math.max(max, value);
  if (
    stretchRange &&
    (effectiveMin < seenRange.min || effectiveMax > seenRange.max)
  ) {
    setSeenRange({ min: effectiveMin, max: effectiveMax });
  }
  const out = `${display ?? value.toString()}${unit}`;
  return (
    <>
      <div className="f">
        <label htmlFor={id}>{label}</label>
        <input
          type="range"
          id={id}
          min={effectiveMin}
          max={effectiveMax}
          step={step}
          value={value}
          disabled={disabledReason !== undefined}
          title={disabledReason}
          onChange={(e) => {
            if (!onChange(Number(e.currentTarget.value))) {
              e.currentTarget.value = value.toString();
            }
          }}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onLostPointerCapture={onLostPointerCapture}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onBlur={onBlur}
        />
        <output htmlFor={id}>{out}</output>
      </div>
      {disabledReason ? <p className="note warnn">{disabledReason}</p> : null}
    </>
  );
}

function ColorRow({
  color,
  onSelect,
}: {
  readonly color: number;
  readonly onSelect: (nextColor: number) => void;
}) {
  const hex = formatHexColor(color);
  const label = colorName(color);
  return (
    <div className="f cols">
      <span className="fl" id="fx-color-label">
        Color
      </span>
      <div className="sws" role="radiogroup" aria-labelledby="fx-color-label">
        {EFFECT_COLORS.map((preset) => (
          <button
            key={preset.hex}
            type="button"
            role="radio"
            aria-checked={hex === preset.hex}
            aria-label={preset.name}
            title={preset.name}
            style={{ backgroundColor: preset.hex }}
            onClick={() => {
              onSelect(preset.value);
            }}
          />
        ))}
        <label className="own" title="Another color">
          <input
            type="color"
            value={hex}
            aria-label="Another color"
            onChange={(e) => {
              const parsed = parseHexColor(e.currentTarget.value);
              if (parsed !== undefined) onSelect(parsed);
            }}
          />
          <StudioIcon name="pen" className="ic" />
        </label>
        <span className="color-word">{label}</span>
      </div>
    </div>
  );
}

export function EffectPanel({ clip }: { readonly clip: LiveEffect }) {
  const studio = useStudio();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const particleCountRef = useRef<HTMLElement | null>(null);
  const rememberedLengthRef = useRef<number>(clip.length ?? 3000);
  const [rememberedClipId, setRememberedClipId] = useState(clip.id);
  const baseSessionRef = useRef<{
    clipId: string;
    base: EffectBase;
    values: EffectControlValues;
    lastEmittedJson: string;
  } | null>(null);
  const { sliderHandlers, applySliderChange } = useSliderGesture(
    "effect",
    clip.id,
    studio,
  );

  if (rememberedClipId !== clip.id) {
    setRememberedClipId(clip.id);
    rememberedLengthRef.current = clip.length ?? 3000;
  } else if (clip.length !== null) {
    rememberedLengthRef.current = clip.length;
  }

  const landscapeWidth =
    studio?.docState.scene.layouts.landscape.size.width ?? 1280;
  const clipJson = useMemo(() => JSON.stringify(clip), [clip]);
  if (
    baseSessionRef.current === null ||
    baseSessionRef.current.clipId !== clip.id ||
    baseSessionRef.current.base.screenWidth !== landscapeWidth ||
    baseSessionRef.current.lastEmittedJson !== clipJson
  ) {
    baseSessionRef.current = {
      clipId: clip.id,
      base: createEffectBase(clip, landscapeWidth),
      values: {},
      lastEmittedJson: clipJson,
    };
  }

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [clip.id]);

  useEffect(() => {
    if (!studio) return;
    return studio.subscribeParticleCount((count) => {
      if (particleCountRef.current) {
        particleCountRef.current.textContent = count.toString();
      }
    });
  }, [studio, clip.id]);

  const controls = useMemo(
    () => readEffectControls(clip, landscapeWidth),
    [clip, landscapeWidth],
  );

  if (!studio) return null;

  const {
    docState,
    analysis,
    closeEffect,
    openFrames,
    openMakeFrames,
    thumbnailUrl,
    clipReturnTarget,
    returnFromClipToSequence,
    pickingMode,
    setPickingMode,
    examplePositionFor,
    setExamplePositionFor,
    runCommand,
    runGestureCommand,
    pictureErrors,
  } = studio;

  const { scene, motion, sizes } = docState;
  const examplePos = examplePositionFor(clip.id);
  const placeHiddenInLayout =
    clip.place.kind === "element" &&
    !analysis.drawnElementIds.has(clip.place.id);

  const sizeEntry = sizes.clips.find((c) => c.clipId === clip.id);
  const sizeBadge =
    !sizeEntry || sizeEntry.bytes === "not-known"
      ? "not known"
      : formatClipRowKb(sizeEntry.bytes).text;
  const recipeBadge = !sizeEntry
    ? "not known"
    : formatClipRowKb(sizeEntry.recipeBytes).text;

  const applyValues = (
    patch: EffectControlValues,
    sliderId?: string,
  ): boolean => {
    const session = baseSessionRef.current;
    if (!session) return false;
    if (sliderId === undefined && studio.hasActiveGesture()) {
      return false;
    }
    const commitPatch = (gestureOwner: string | undefined) => {
      const nextValues: EffectControlValues = { ...session.values, ...patch };
      const nextClip = buildEffectFromBase(session.base, nextValues);
      session.values = nextValues;
      session.lastEmittedJson = JSON.stringify(nextClip);
      if (gestureOwner !== undefined) {
        runGestureCommand(
          { kind: "change-clip", clipId: clip.id, clip: nextClip },
          gestureOwner,
        );
      } else {
        runCommand({ kind: "change-clip", clipId: clip.id, clip: nextClip });
      }
    };
    if (sliderId !== undefined) {
      return applySliderChange(sliderId, commitPatch);
    }
    commitPatch(undefined);
    return true;
  };

  const changePlace = (nextPlace: Place) => {
    if (studio.hasActiveGesture()) return;
    setPickingMode(null);
    const nextClip = changeEffectPlace(clip, nextPlace, landscapeWidth);
    runCommand({
      kind: "change-clip",
      clipId: clip.id,
      clip: nextClip,
    });
  };

  const changeSprite = (nextSprite: ParticleRecipe["sprite"]) => {
    const nextClip = changeEffectSprite(clip, nextSprite);
    runCommand({
      kind: "change-clip",
      clipId: clip.id,
      clip: nextClip,
    });
  };

  // Scene pictures available for particle sprite selection: ONLY repeating frames clips + pictures already used by effects.
  const sceneAnimationPictures = useMemo(() => {
    const list: Array<{
      readonly key: string;
      readonly label: string;
      readonly sprite: ParticleRecipe["sprite"];
      readonly active: boolean;
      readonly pictureId: string;
      readonly count?: number;
      readonly columns?: number;
    }> = [];
    const seen = new Set<string>();
    const currentSprite =
      clip.recipe.kind === "particles" ? clip.recipe.sprite : undefined;

    for (const c of repeatingFramesClips(motion)) {
      const key = `frames:${c.sheet}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const active =
        currentSprite?.kind === "frames" && currentSprite.sheet === c.sheet;
      list.push({
        key,
        label: c.name,
        sprite: {
          kind: "frames",
          sheet: c.sheet,
          count: c.count,
          columns: c.columns,
          fps: c.fps,
        },
        active,
        pictureId: c.sheet,
        count: c.count,
        columns: c.columns,
      });
    }

    for (const c of motion?.clips ?? []) {
      if (c.kind === "effect" && c.recipe.kind === "particles") {
        const sp = c.recipe.sprite;
        if (sp.kind === "picture") {
          const key = `picture:${sp.pictureId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          list.push({
            key,
            label: analysis.pictureLabels.get(sp.pictureId) ?? sp.pictureId,
            sprite: sp,
            active:
              currentSprite?.kind === "picture" &&
              currentSprite.pictureId === sp.pictureId,
            pictureId: sp.pictureId,
          });
        } else if (sp.kind === "frames") {
          const key = `frames:${sp.sheet}`;
          if (seen.has(key)) continue;
          seen.add(key);
          list.push({
            key,
            label: analysis.pictureLabels.get(sp.sheet) ?? sp.sheet,
            sprite: sp,
            active:
              currentSprite?.kind === "frames" &&
              currentSprite.sheet === sp.sheet,
            pictureId: sp.sheet,
            count: sp.count,
            columns: sp.columns,
          });
        }
      }
    }
    return list;
  }, [analysis.pictureLabels, clip.recipe, motion]);

  const activeFramesSprite =
    clip.recipe.kind === "particles" && clip.recipe.sprite.kind === "frames"
      ? clip.recipe.sprite
      : undefined;
  const matchingFramesClip =
    activeFramesSprite !== undefined
      ? motion?.clips.find(
          (c) => c.kind === "frames" && c.sheet === activeFramesSprite.sheet,
        )
      : undefined;
  const activeFramesSheetBytes =
    activeFramesSprite !== undefined
      ? docState.pictureFiles[activeFramesSprite.sheet]?.bytes
      : undefined;

  const appearsAt = effectUsesAppearsAt(clip);
  const elements = analysis.realItems.filter(
    (item) => item.target.kind === "element",
  );
  const reelCells: Array<{
    readonly column: number;
    readonly row: number;
    readonly label: string;
  }> = [];
  for (let r = 0; r < scene.grid.rows; r += 1) {
    for (let c = 0; c < scene.grid.columns; c += 1) {
      reelCells.push({
        column: c,
        row: r,
        label: `Reel ${(c + 1).toString()}, row ${(r + 1).toString()}`,
      });
    }
  }

  const clipStatus = analysis
    .itemByKey("scene")
    ?.clips.find((s) => s.clip.id === clip.id);
  const missingPictureProblem = clipStatus?.problems.find(
    (p) => p.code === "missing-picture",
  );
  const hasLoadError =
    clip.recipe.kind === "particles" &&
    clip.recipe.sprite.kind !== "shape" &&
    pictureErrors.some((e) => {
      if (clip.recipe.kind !== "particles") return false;
      return clip.recipe.sprite.kind === "frames"
        ? e.pictureId === clip.recipe.sprite.sheet
        : clip.recipe.sprite.kind === "picture"
          ? e.pictureId === clip.recipe.sprite.pictureId
          : false;
    });

  const particleControls = controls.kind === "particles" ? controls : undefined;
  const showPictureSection =
    clip.recipe.kind === "particles" &&
    (clip.recipe.sprite.kind !== "shape" ||
      clip.recipe.sprite.shape === "coin" ||
      (particleControls !== undefined &&
        !particleControls.rising &&
        particleControls.emissionKind === "stream"));

  const showKeepsGoing =
    controls.kind === "sheen" ||
    controls.kind === "glow" ||
    controls.rising ||
    controls.keepsGoing;

  return (
    <>
      <div className="panel-head">
        <div className="panel-title">
          {clipReturnTarget ? (
            <Button
              type="button"
              size="small"
              variant="secondary"
              className="panel-back-seq"
              onClick={returnFromClipToSequence}
            >
              <StudioIcon name="back" />
              Back to {clipReturnTarget.sequenceName}
            </Button>
          ) : (
            <IconButton
              type="button"
              size="small"
              className="panel-back"
              label="Back"
              onClick={closeEffect}
            >
              <StudioIcon name="back" />
            </IconButton>
          )}
          <h2 ref={headingRef} tabIndex={-1}>
            {clip.name}
          </h2>
          <span
            className="kb"
            title="What this clip adds to the game's download"
          >
            {sizeBadge}
          </span>
        </div>
        <p className="panel-sub">
          The scene · Live effect. Many small pictures or light, worked out as
          it plays.
        </p>
      </div>

      <div className="panel-body fx-panel">
        {missingPictureProblem || hasLoadError ? (
          <section className="panel-sec">
            <div className="warnbox">
              {missingPictureProblem?.message ??
                "This effect's picture can't be read."}
            </div>
          </section>
        ) : null}

        <section className="panel-sec" aria-label="Where it appears">
          <div className="where">
            <label htmlFor="where">
              {appearsAt ? "Appears at" : "Comes from"}
            </label>
            <select
              className="field"
              id="where"
              value={placeToValue(clip.place)}
              onChange={(e) => {
                const next = valueToPlace(e.currentTarget.value);
                if (next) changePlace(next);
              }}
            >
              {!(
                (controls.kind === "glow" || controls.kind === "sheen") &&
                clip.place.kind !== "screen"
              ) ? (
                <option value="screen">Whole screen</option>
              ) : null}
              <option value="game">Where the game picks</option>
              <optgroup label="An element">
                {elements.map((el) => (
                  <option
                    key={el.key}
                    value={`element:${el.target.kind === "element" ? el.target.id : ""}`}
                  >
                    {el.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="A fixed place on the reels">
                {reelCells.map((cell) => (
                  <option
                    key={`reel:${cell.column.toString()},${cell.row.toString()}`}
                    value={`reel:${cell.column.toString()},${cell.row.toString()}`}
                  >
                    {cell.label}
                  </option>
                ))}
              </optgroup>
            </select>
            <Button
              type="button"
              variant="secondary"
              aria-pressed={pickingMode === "place"}
              onClick={() => {
                setPickingMode(pickingMode === "place" ? null : "place");
              }}
            >
              <StudioIcon name="pin" className="ic" />
              Pick
            </Button>
          </div>

          {(controls.kind === "glow" || controls.kind === "sheen") &&
          clip.place.kind === "screen" ? (
            <p className="note warnn" style={{ marginTop: "6px" }}>
              This needs a picture. Choose an element or a place on the reels.
            </p>
          ) : null}

          {placeHiddenInLayout ? (
            <p className="note warnn" style={{ marginTop: "6px" }}>
              Not seen in this layout.
            </p>
          ) : null}

          {clip.place.kind === "game" ? (
            <div className="gamebox">
              <span className="chip chip-mec">Mechanaria picks the place</span>
              <p className="note">
                The game chooses it as it plays, for example where a win landed.
                The place shown here is only an example.
              </p>
              <div className="where">
                <label htmlFor="sample">Example</label>
                <select
                  className="field"
                  id="sample"
                  value={`${examplePos.column.toString()},${examplePos.row.toString()}`}
                  onChange={(e) => {
                    const [c, r] = e.currentTarget.value.split(",").map(Number);
                    if (
                      c !== undefined &&
                      r !== undefined &&
                      Number.isInteger(c) &&
                      Number.isInteger(r)
                    ) {
                      setPickingMode(null);
                      setExamplePositionFor(clip.id, { column: c, row: r });
                    }
                  }}
                >
                  {reelCells.map((cell) => (
                    <option
                      key={`ex:${cell.column.toString()},${cell.row.toString()}`}
                      value={`${cell.column.toString()},${cell.row.toString()}`}
                    >
                      {cell.label}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="secondary"
                  aria-pressed={pickingMode === "example"}
                  onClick={() => {
                    setPickingMode(
                      pickingMode === "example" ? null : "example",
                    );
                  }}
                >
                  Move
                </Button>
              </div>
            </div>
          ) : null}
        </section>

        <section className="panel-sec">
          <div className="panel-sec-h">
            <h3>Recipe</h3>
          </div>

          {controls.kind === "particles" ? (
            <>
              <EffectSlider
                id="fx-amount"
                label="Amount"
                value={controls.amount}
                min={5}
                max={
                  controls.emissionKind === "stream"
                    ? Math.max(5, controls.amountMax)
                    : 60
                }
                step={1}
                unit={controls.emissionKind === "stream" ? " a sec." : ""}
                stretchRange={false}
                disabledReason={controls.disabled.amount}
                onChange={(v) => applyValues({ amount: v }, "amount")}
                {...sliderHandlers("amount", controls.amount.toString())}
              />
              {controls.atLimit ? (
                <p className="note warnn">
                  As many as a phone can draw: 400 in the air at once.{" "}
                  {controls.rising
                    ? "A faster rise leaves room for more."
                    : "A faster fall leaves room for more."}
                </p>
              ) : null}

              {controls.emissionKind === "stream" ? (
                <EffectSlider
                  id="fx-speed"
                  label={controls.rising ? "Rise speed" : "Fall speed"}
                  value={controls.speedPct}
                  min={40}
                  max={200}
                  step={5}
                  unit="%"
                  disabledReason={controls.disabled.speed}
                  onChange={(v) => applyValues({ speedPct: v }, "speed")}
                  {...sliderHandlers("speed", controls.speedPct.toString())}
                />
              ) : null}

              <EffectSlider
                id="fx-width"
                label={controls.emissionKind === "burst" ? "Spread" : "Width"}
                value={controls.widthPct}
                min={10}
                max={120}
                step={5}
                unit="%"
                disabledReason={controls.disabled.width}
                onChange={(v) => applyValues({ widthPct: v }, "width")}
                {...sliderHandlers("width", controls.widthPct.toString())}
              />

              {!controls.rising && controls.emissionKind === "stream" ? (
                <EffectSlider
                  id="fx-spin"
                  label="Spin"
                  value={controls.spinPct}
                  min={0}
                  max={200}
                  step={5}
                  unit="%"
                  disabledReason={controls.disabled.spin}
                  onChange={(v) => applyValues({ spinPct: v }, "spin")}
                  {...sliderHandlers("spin", controls.spinPct.toString())}
                />
              ) : null}

              <EffectSlider
                id="fx-size"
                label="Size"
                value={controls.sizePct}
                min={40}
                max={200}
                step={5}
                unit="%"
                disabledReason={controls.disabled.size}
                onChange={(v) => applyValues({ sizePct: v }, "size")}
                {...sliderHandlers("size", controls.sizePct.toString())}
              />

              {!showPictureSection ? (
                <ColorRow
                  color={controls.color}
                  onSelect={(nextColor) => {
                    applyValues({ color: nextColor });
                  }}
                />
              ) : null}
            </>
          ) : null}

          {controls.kind === "sheen" ? (
            <>
              <EffectSlider
                id="fx-angle"
                label="Angle"
                value={controls.angleDeg}
                min={-60}
                max={60}
                step={1}
                unit="°"
                disabledReason={controls.disabled.angle}
                onChange={(v) => applyValues({ angleDeg: v }, "angle")}
                {...sliderHandlers("angle", controls.angleDeg.toString())}
              />
              <EffectSlider
                id="fx-swidth"
                label="Width"
                value={controls.widthPct}
                min={2}
                max={50}
                step={1}
                unit="%"
                disabledReason={controls.disabled.width}
                onChange={(v) =>
                  applyValues({ sheenWidthPct: v }, "sheen-width")
                }
                {...sliderHandlers("sheen-width", controls.widthPct.toString())}
              />
              <EffectSlider
                id="fx-strength"
                label="Strength"
                value={controls.strengthPct}
                min={0}
                max={100}
                step={5}
                unit="%"
                onChange={(v) => applyValues({ strengthPct: v }, "strength")}
                {...sliderHandlers("strength", controls.strengthPct.toString())}
              />
              <EffectSlider
                id="fx-every"
                label="Every"
                value={controls.everySec}
                min={0.5}
                max={8}
                step={0.1}
                unit=" s"
                display={controls.everySec.toFixed(1)}
                disabledReason={controls.disabled.every}
                onChange={(v) => applyValues({ everySec: v }, "every")}
                {...sliderHandlers("every", controls.everySec.toString())}
              />
              <ColorRow
                color={controls.color}
                onSelect={(nextColor) => {
                  applyValues({ color: nextColor });
                }}
              />
            </>
          ) : null}

          {controls.kind === "glow" ? (
            <>
              <EffectSlider
                id="fx-reach"
                label="Reach"
                value={controls.reachPx}
                min={5}
                max={200}
                step={1}
                unit=" px"
                disabledReason={controls.disabled.reach}
                onChange={(v) => applyValues({ reachPx: v }, "reach")}
                {...sliderHandlers("reach", controls.reachPx.toString())}
              />
              <EffectSlider
                id="fx-strength"
                label="Strength"
                value={controls.strengthPct}
                min={0}
                max={100}
                step={5}
                unit="%"
                onChange={(v) => applyValues({ strengthPct: v }, "strength")}
                {...sliderHandlers("strength", controls.strengthPct.toString())}
              />
              <ColorRow
                color={controls.color}
                onSelect={(nextColor) => {
                  applyValues({ color: nextColor });
                }}
              />
            </>
          ) : null}

          {showKeepsGoing ? (
            <div className="f">
              <span className="fl" id="fx-keeps-going">
                Keeps going
              </span>
              <span className="note fx-dim">
                {controls.keepsGoing ? "Until the game stops it" : "Plays once"}
              </span>
              <button
                type="button"
                className="toggle"
                role="switch"
                aria-checked={controls.keepsGoing}
                aria-labelledby="fx-keeps-going"
                disabled={controls.disabled.keepsGoing !== undefined}
                title={controls.disabled.keepsGoing}
                onClick={() => {
                  const nextKeepsGoing = !controls.keepsGoing;
                  applyValues(
                    nextKeepsGoing
                      ? { keepsGoing: true }
                      : {
                          keepsGoing: false,
                          lastsMs: rememberedLengthRef.current,
                        },
                  );
                }}
              />
            </div>
          ) : null}
          {controls.disabled.keepsGoing ? (
            <p className="note warnn">{controls.disabled.keepsGoing}</p>
          ) : null}

          {!controls.keepsGoing ? (
            <EffectSlider
              id="fx-lasts"
              label="Lasts"
              value={controls.lastsSec}
              min={controls.minLastsSec}
              max={Math.max(8, controls.minLastsSec)}
              step={0.1}
              unit=" s"
              display={controls.lastsSec.toFixed(1)}
              stretchRange={false}
              disabledReason={controls.disabled.lasts}
              onChange={(v) =>
                applyValues({ lastsMs: Math.round(v * 1000) }, "lasts")
              }
              {...sliderHandlers("lasts", controls.lastsSec.toString())}
            />
          ) : null}

          {controls.kind === "particles" ? (
            <div className="kv">
              <span>In the air right now</span>
              <b ref={particleCountRef}>0</b>
            </div>
          ) : null}

          {!showPictureSection ? (
            <p className="note fx-size-note" style={{ marginTop: "6px" }}>
              <b className="fx-size-lead">Adds {recipeBadge}.</b>{" "}
              {controls.kind === "glow"
                ? "The glow is drawn live, so there are no pictures to send."
                : controls.kind === "sheen"
                  ? "The sheen is drawn live, so there are no pictures to send."
                  : "Circles and stars are drawn live, so there are no pictures to send."}
            </p>
          ) : null}
        </section>

        {showPictureSection && clip.recipe.kind === "particles" ? (
          <section className="panel-sec">
            <div className="panel-sec-h">
              <h3>Picture</h3>
              {activeFramesSprite ? (
                <>
                  <span className="spacer" />
                  <span className="chip">Frames clip</span>
                </>
              ) : null}
            </div>
            {activeFramesSprite
              ? (() => {
                  const sheetUrl = thumbnailUrl(activeFramesSprite.sheet);
                  const cols = Math.max(1, activeFramesSprite.columns);
                  const rows = Math.max(
                    1,
                    Math.ceil(activeFramesSprite.count / cols),
                  );
                  const framesKb =
                    activeFramesSheetBytes !== undefined
                      ? formatClipRowKb(activeFramesSheetBytes).text
                      : "not known";
                  const cardLabel =
                    matchingFramesClip?.name ??
                    analysis.pictureLabels.get(activeFramesSprite.sheet) ??
                    activeFramesSprite.sheet;
                  const inner = (
                    <>
                      <span className="pic pic-frame" aria-hidden="true">
                        {sheetUrl ? (
                          <img
                            src={sheetUrl}
                            alt=""
                            style={{
                              width: `${(cols * 100).toString()}%`,
                              height: `${(rows * 100).toString()}%`,
                              maxWidth: "none",
                              objectFit: "fill",
                              objectPosition: "0 0",
                              display: "block",
                            }}
                          />
                        ) : (
                          <StudioIcon name="frames" className="ic" />
                        )}
                      </span>
                      <span className="tx">
                        <b>{cardLabel}</b>
                        <small>
                          <StudioIcon name="frames" className="ic" />
                          {activeFramesSprite.count.toString()} pictures
                        </small>
                      </span>
                      <span className="kb">{framesKb}</span>
                    </>
                  );
                  return matchingFramesClip ? (
                    <button
                      type="button"
                      className="clip fx-frames-card"
                      onClick={() => {
                        openFrames(matchingFramesClip.id);
                      }}
                    >
                      {inner}
                    </button>
                  ) : (
                    <div className="clip fx-frames-card">{inner}</div>
                  );
                })()
              : null}
            <div
              className="picks pp"
              style={activeFramesSprite ? { marginTop: "8px" } : undefined}
              role="group"
              aria-label="Picture of each piece"
            >
              {(["circle", "star", "coin"] as const).map((shape) => {
                const active =
                  clip.recipe.kind === "particles" &&
                  clip.recipe.sprite.kind === "shape" &&
                  clip.recipe.sprite.shape === shape;
                const shapeColor = formatHexColor(
                  controls.kind === "particles" ? controls.color : 0xffc53a,
                );
                return (
                  <button
                    key={shape}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      changeSprite({ kind: "shape", shape });
                    }}
                  >
                    <svg viewBox="-50 -50 100 100" aria-hidden="true">
                      {shape === "circle" ? (
                        <circle r="34" fill={shapeColor} />
                      ) : shape === "star" ? (
                        <path
                          d="M0-44l12 28 31 3-24 20 8 30L0 21l-27 16 8-30-24-20 31-3z"
                          fill={shapeColor}
                        />
                      ) : (
                        <>
                          <ellipse
                            rx="32"
                            ry="38"
                            fill="#ffc53a"
                            stroke="#8d5208"
                            strokeWidth="6"
                          />
                          <path
                            d="M0-22L16-11v22L0 22-16 11V-11z"
                            fill="#fff0b0"
                          />
                        </>
                      )}
                    </svg>
                    {shape}
                  </button>
                );
              })}
              {sceneAnimationPictures.map((pic) => {
                const url = thumbnailUrl(pic.pictureId);
                const cols = Math.max(1, pic.columns ?? 1);
                const rows = Math.max(1, Math.ceil((pic.count ?? 1) / cols));
                return (
                  <button
                    key={pic.key}
                    type="button"
                    aria-pressed={pic.active}
                    onClick={() => {
                      changeSprite(pic.sprite);
                    }}
                  >
                    {url ? (
                      <span className="pp-thumb" aria-hidden="true">
                        <img
                          src={url}
                          alt=""
                          style={
                            pic.count !== undefined
                              ? {
                                  width: `${(cols * 100).toString()}%`,
                                  height: `${(rows * 100).toString()}%`,
                                }
                              : {
                                  width: "100%",
                                  height: "100%",
                                  objectFit: "contain",
                                }
                          }
                        />
                      </span>
                    ) : (
                      <StudioIcon name="frames" className="ic" />
                    )}
                    {pic.label}
                  </button>
                );
              })}
              <button
                type="button"
                onClick={() => {
                  openMakeFrames("turn", {
                    forEffectId: clip.id,
                    forEffectName: clip.name,
                  });
                }}
              >
                <StudioIcon name="plus" className="ic" />
                New picture
              </button>
            </div>
            {clip.recipe.sprite.kind === "shape" ? (
              <>
                <div style={{ height: "8px" }} />
                <ColorRow
                  color={
                    controls.kind === "particles" ? controls.color : 0xffc53a
                  }
                  onSelect={(nextColor) => {
                    applyValues({ color: nextColor });
                  }}
                />
              </>
            ) : null}
            <p className="note fx-size-note" style={{ marginTop: "8px" }}>
              {clip.recipe.sprite.kind === "shape" ? (
                <>
                  <b className="fx-size-lead">Adds {recipeBadge}.</b>{" "}
                  {clip.recipe.sprite.shape === "coin"
                    ? "The coins are drawn live, so there are no pictures to send."
                    : "Circles and stars are drawn live, so there are no pictures to send."}
                </>
              ) : matchingFramesClip ? (
                <>
                  <b className="fx-size-lead">The recipe adds {recipeBadge}.</b>{" "}
                  The pictures are a clip of their own and are sent once,
                  however many pieces fall.
                </>
              ) : (
                <>
                  <b className="fx-size-lead">The recipe adds {recipeBadge}.</b>{" "}
                  {sizeEntry?.sharesPicture
                    ? "The pictures are sent once, however many pieces fall."
                    : "Sent once."}
                </>
              )}
            </p>
          </section>
        ) : null}
      </div>
    </>
  );
}
