import { Button } from "@slotbench/ui/button";
import { useState } from "react";
import type { FormEvent } from "react";
import type { StudioDraft } from "../model/draft";
import type { LinesDraft } from "../model/lines-draft";
import {
  editModeSection,
  linesMode,
  modeEditLabel,
} from "../model/mode-overrides";
import {
  maxReelLength,
  reelConstraints,
  resizeReels,
  setReelConstraints,
} from "../model/reel-constraints";

interface Props {
  draft: StudioDraft<LinesDraft>;
  value: LinesDraft;
  modeId?: string;
  readOnly?: boolean;
  reel: number;
  pending: boolean;
  revision: number;
}

export function ReelLengthControls({
  draft,
  value,
  modeId = linesMode.id,
  readOnly = false,
  reel,
  pending,
  revision,
}: Props) {
  const [all, setAll] = useState(false);
  const reels = all ? value.strips.map((_, index) => index) : [reel];
  const rules = reelConstraints(value, reel);
  const length = value.strips[reel]?.length;

  return (
    <details className="studio-reel-lengths">
      <summary>Configure lengths</summary>
      <label className="studio-reel-field">
        Resize scope
        <select
          value={all ? "all" : "one"}
          onChange={(event) => setAll(event.currentTarget.value === "all")}
        >
          <option value="one">Selected reel</option>
          <option value="all">All reels</option>
        </select>
      </label>
      <ReelForm
        key={`length:${modeId}:${revision}:${all ? "all" : reel}`}
        draft={draft}
        modeId={modeId}
        readOnly={readOnly}
        pending={pending}
        label={all ? "Resize reel bank" : `Resize reel ${reel + 1}`}
        submit="Apply lengths"
        change={(current, fields) => {
          const fill = fields.get("fill");
          return resizeReels(
            current,
            new Map(
              reels.map((index) => [
                index,
                Number(fields.get(`length-${index}`)),
              ]),
            ),
            typeof fill === "string" ? fill : "",
          );
        }}
      >
        <div className="studio-reel-fields">
          {reels.map((index) => (
            <label className="studio-reel-field" key={index}>
              Reel {index + 1} length
              <input
                name={`length-${index}`}
                type="number"
                min={1}
                max={maxReelLength}
                required
                defaultValue={value.strips[index]?.length}
              />
            </label>
          ))}
          <label className="studio-reel-field">
            Symbol for new stops
            <select name="fill">
              {value.symbols
                .filter(({ enabled }) => enabled)
                .map(({ id, name }) => (
                  <option value={id} key={id}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
        </div>
        <p className="studio-symbol-note">
          Shortening trims the end. Adding stops preserves the current order.
        </p>
      </ReelForm>
      <ReelForm
        key={`bounds:${modeId}:${revision}:${reel}`}
        draft={draft}
        modeId={modeId}
        readOnly={readOnly}
        pending={pending}
        label={`Reel ${reel + 1} length constraints`}
        submit="Apply constraints"
        change={(current, fields) => {
          const min = fields.get("min");
          const max = fields.get("max");
          const fixed = fields.has("fixed") ? length : undefined;
          return setReelConstraints(current, {
            reel,
            counts: rules.counts,
            ...(min !== "" && { min: Number(min) }),
            ...(max !== "" && { max: Number(max) }),
            ...(fixed !== undefined && { fixed }),
          });
        }}
      >
        <div className="studio-reel-fields">
          <label className="studio-reel-field">
            Minimum length
            <input
              name="min"
              type="number"
              min={1}
              max={maxReelLength}
              placeholder="1"
              defaultValue={rules.min}
            />
          </label>
          <label className="studio-reel-field">
            Maximum length
            <input
              name="max"
              type="number"
              min={1}
              max={maxReelLength}
              placeholder={String(maxReelLength)}
              defaultValue={rules.max}
            />
          </label>
        </div>
        <label className="studio-reel-fixed">
          <input
            name="fixed"
            type="checkbox"
            defaultChecked={rules.fixed !== undefined}
          />
          Fix length at {length} stops
        </label>
      </ReelForm>
    </details>
  );
}

function ReelForm({
  draft,
  modeId,
  readOnly,
  pending,
  label,
  submit,
  change,
  children,
}: {
  draft: StudioDraft<LinesDraft>;
  modeId: string;
  readOnly: boolean;
  pending: boolean;
  label: string;
  submit: string;
  change: (value: LinesDraft, fields: FormData) => LinesDraft;
  children: React.ReactNode;
}) {
  const [problem, setProblem] = useState("");

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || draft.pending.get()) return;
    const fields = new FormData(event.currentTarget);
    try {
      draft.edit(
        modeEditLabel(draft.revision.get().value, modeId, label),
        (current) =>
          editModeSection(current, modeId, "reels", (modeDraft) =>
            change(modeDraft, fields),
          ),
      );
      setProblem("");
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setProblem(error.message);
    }
  }

  return (
    <form onSubmit={apply}>
      <fieldset disabled={readOnly || pending}>
        <legend>{label}</legend>
        {children}
        <Button
          type="submit"
          variant="secondary"
          wrap
          className="studio-preview-full"
        >
          {submit}
        </Button>
        {problem && <p role="alert">{problem}</p>}
      </fieldset>
    </form>
  );
}
