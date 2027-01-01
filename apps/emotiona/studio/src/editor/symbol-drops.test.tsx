import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import definition from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-drops-v8.json";
import { previewDefinition } from "../library/imports";
import { decodeLinesDraft } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardLines } from "../model/lines-starter";
import { classicWinRules } from "../round-contract/win-rules";
import {
  StageInspectorHostProvider,
  StageInspectorPortalHosts,
  StageInspectorScopeProvider,
  useStageInspectorHost,
} from "../stage-kit/inspector-slot";
import { GridEffectsEditor } from "./grid-effects-editor";

const noop = () => undefined;
const emptyGrid = { repeat: "none", limit: 0, actions: [] } as const;

function Harness({
  initial,
  onEdit,
  open,
}: {
  initial: LinesDraft;
  onEdit: (label: string, next: LinesDraft) => void;
  open: (view: string) => void;
}) {
  const { store, setStageHost } = useStageInspectorHost(noop, noop);
  const [draft, setDraft] = useState(initial);
  return (
    <StageInspectorHostProvider store={store}>
      <StageInspectorScopeProvider
        stageId="game"
        active
        openInspector={noop}
        closeInspector={noop}
      >
        <GridEffectsEditor
          value={draft}
          config={draft.gridEffects!}
          edit={(label, change) => {
            const next = decodeLinesDraft(change(draft));
            onEdit(label, next);
            setDraft(next);
          }}
          revisionId={1}
          onOpenGameView={open}
        />
      </StageInspectorScopeProvider>
      <aside>
        <StageInspectorPortalHosts
          stages={["game"]}
          activeStage="game"
          available
          setStageHost={setStageHost}
        />
      </aside>
    </StageInspectorHostProvider>
  );
}

async function setup(initial: LinesDraft) {
  const user = userEvent.setup();
  const onEdit = vi.fn<(label: string, next: LinesDraft) => void>();
  const open = vi.fn<(view: string) => void>();
  render(<Harness initial={initial} onEdit={onEdit} open={open} />);
  await user.click(screen.getByRole("button", { name: "Rules" }));
  const card = within(screen.getByRole("group", { name: "Symbol drops" }));
  return { user, card, onEdit, open };
}

it("explains what Classic Win Rules still need and links there", async () => {
  const draft = decodeLinesDraft({
    ...orchardLines,
    winRules: classicWinRules,
    gridEffects: emptyGrid,
  });
  const { user, card, open, onEdit } = await setup(draft);
  expect(
    card.getByRole("button", { name: "Enable symbol drops" }),
  ).toBeDisabled();
  expect(
    card.getByText(
      "Classic Win Rules start at one match. Set the minimum to 3 and remove awards for one or two matches.",
    ),
  ).toBeVisible();
  expect(card.getByText(/paylines that stay on one row/u)).toBeVisible();
  await user.click(card.getByRole("button", { name: "Open Win Rules" }));
  expect(open).toHaveBeenCalledWith("Win Rules");
  expect(onEdit).not.toHaveBeenCalled();
});

it("edits the collector, values and removal one undo step at a time", async () => {
  // Longer reels leave room to try other value symbols.
  const imported = previewDefinition(
    JSON.stringify({
      ...definition,
      modes: definition.modes.map((mode) => ({
        ...mode,
        strips: mode.strips.map((strip) => [...strip, "A", "A", "A"]),
      })),
    }),
  );
  const { user, card, onEdit } = await setup(imported);
  const last = () => onEdit.mock.lastCall![1].gridEffects?.symbolDrops;

  await user.selectOptions(card.getByLabelText("Collector"), "B");
  expect(last()?.collector).toBe("B");

  const value = card.getByLabelText("Value of P (× wager)");
  await user.clear(value);
  await user.type(value, "2.5{Enter}");
  expect(last()?.values[0]).toEqual(["P", "2500000"]);

  await user.selectOptions(card.getByLabelText("Value symbol 2"), "C");
  expect(last()?.values.map(([symbol]) => symbol)).toEqual(["C", "P"]);

  await user.selectOptions(
    card.getByLabelText("When value symbols leave"),
    "collected",
  );
  expect(last()?.leave).toBe("collected");
  await user.selectOptions(
    card.getByLabelText("When value symbols leave"),
    "always",
  );
  expect(last()).not.toHaveProperty("leave");

  await user.click(card.getByRole("button", { name: "Add value symbol" }));
  expect(last()?.values).toHaveLength(3);
  await user.click(card.getByRole("button", { name: "Remove value symbol C" }));
  expect(last()?.values).toHaveLength(2);
  expect(onEdit).toHaveBeenCalledTimes(7);

  // A symbol with line awards can never be a value symbol.
  expect(
    within(card.getByLabelText("Value symbol 1")).queryByRole("option", {
      name: "A",
    }),
  ).toBeNull();
});

it("says which reel a value symbol would leave too short", async () => {
  const imported = previewDefinition(JSON.stringify(definition));
  const { user, card, onEdit } = await setup(imported);
  await user.selectOptions(card.getByLabelText("Value symbol 2"), "C");
  expect(card.getByRole("alert")).toHaveTextContent(
    "Reel 5 needs at least 3 stops that stay.",
  );
  await user.click(card.getByRole("button", { name: "Open Reels" }));
  expect(onEdit).not.toHaveBeenCalled();
});

it("refuses a value that cannot be stored and enables and disables", async () => {
  const imported = previewDefinition(JSON.stringify(definition));
  const { user, card, onEdit } = await setup(imported);
  const value = card.getByLabelText("Value of P (× wager)");
  await user.clear(value);
  await user.type(value, "0{Enter}");
  expect(card.getByRole("alert")).toHaveTextContent(
    "Enter a value from 0.000001× to 1000000×.",
  );
  expect(onEdit).not.toHaveBeenCalled();

  await user.click(card.getByRole("button", { name: "Disable symbol drops" }));
  expect(onEdit.mock.lastCall![1].gridEffects?.symbolDrops).toBeUndefined();
  await user.click(card.getByRole("button", { name: "Enable symbol drops" }));
  expect(
    onEdit.mock.lastCall![1].gridEffects?.symbolDrops?.values,
  ).toHaveLength(1);
});
