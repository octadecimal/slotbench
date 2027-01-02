import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import type { ReactElement } from "react";
import { flushSync } from "react-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStudioDraft, signal } from "../model/draft";
import { StudioHost } from "./host";
import { ConfirmDialog } from "../stage-kit/draft-confirm-dialog";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import { TourHostContext } from "../stage-kit/signals";
import { decodeLinesDraft } from "../model/lines-draft";
import { LinesInspector } from "./lines-inspector";
import { orchardLines } from "../model/lines-starter";
import { studioRegistry } from "./production";
import type {
  EditorProps,
  Stage,
  StudioRegistry,
  StudioSource,
} from "../model/registry";
import { GenerationSelectionProvider } from "../runs/selection";
import { StudioShell, useReportDraftConflict } from "./shell";
import {
  phoneMediaQuery,
  wideToggleMediaQuery,
} from "../stage-kit/sticky-chrome";
import {
  STUDIO_PREFERENCES_STORAGE_KEY,
  resetPreferences,
} from "../preferences";

const source: StudioSource = {
  id: "status-test",
  name: "Status test",
  label: "Start status test",
  kind: "custom",
  input: () => 1,
};

const registry: StudioRegistry<number> = {
  capabilities: new Set(),
  decode: Number,
  modes: () => [],
  sources: [source],
  editors: {},
  panels: {},
};

it("opens Jump to from the keyboard and dismisses it back to the trigger", async () => {
  const user = userEvent.setup();
  render(
    <StudioShell
      available={["game"]}
      draft={createStudioDraft(1, Number, "base")}
      registry={registry}
      source={source}
      stage="game"
      visible
      onStage={() => undefined}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Jump to" });
  trigger.focus();
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Jump to" });
  expect(within(palette).getByRole("combobox")).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
});

it("updates registered palette actions and disables them while edits are pending", async () => {
  const user = userEvent.setup();
  const draft = createStudioDraft(1, Number, "base");
  const ready = signal(false);
  const check = vi.fn();
  const localRegistry: StudioRegistry<number> = {
    ...registry,
    editors: {
      targets: {
        requires: [],
        View: () => null,
        actionState: () => ready,
        actions: ({ draft }) => ({
          primary: { label: "Continue", onClick: () => undefined },
          palette: [
            {
              label: "Check feasibility",
              disabled:
                !ready.get() ||
                draft.mode.get() !== "free-spins" ||
                draft.selection.get()?.id !== "target",
              onClick: check,
            },
          ],
        }),
      },
    },
  };
  render(
    <StudioShell
      available={["targets"]}
      draft={draft}
      registry={localRegistry}
      source={source}
      stage="targets"
      visible
      onStage={() => undefined}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Jump to" }));
  await user.type(screen.getByRole("combobox"), "feas");
  const option = screen.getByRole("option", {
    name: "Check feasibility",
  });
  expect(option).toHaveAttribute("aria-disabled", "true");
  act(() => ready.set(true));
  expect(option).toHaveAttribute("aria-disabled", "true");
  act(() => draft.setMode("free-spins"));
  expect(option).toHaveAttribute("aria-disabled", "true");
  act(() => draft.select({ kind: "target", id: "target" }));
  expect(option).not.toHaveAttribute("aria-disabled");
  act(() => draft.setMode("base"));
  expect(option).toHaveAttribute("aria-disabled", "true");
  act(() => draft.setMode("free-spins"));
  act(() => draft.select(null));
  expect(option).toHaveAttribute("aria-disabled", "true");
  act(() => draft.select({ kind: "target", id: "target" }));
  act(() => draft.setPending(true, "targets"));
  expect(option).toHaveAttribute("aria-disabled", "true");
  await user.keyboard("{Enter}");
  expect(check).not.toHaveBeenCalled();
  act(() => draft.setPending(false));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
});

it("blocks Jump to and shortcut help during tour loading and cardless transitions", async () => {
  const user = userEvent.setup();
  const draft = createStudioDraft(1, Number, "base");
  const onStage = vi.fn();
  const onOpenPlaytest = vi.fn();
  const localRegistry: StudioRegistry<number> = {
    ...registry,
    playtest: () => <p>Playtest body</p>,
  };
  function workspace(active: boolean, loading: boolean, launched: boolean) {
    return (
      <TourHostContext.Provider
        value={{
          active,
          loading,
          launchId: launched ? "quick" : null,
          startTour: vi.fn(),
          endTour: vi.fn(),
          setSheetDock: vi.fn(),
          stickyHeight: 0,
          setStickyHeight: vi.fn(),
          pinToolbar: false,
          setPinToolbar: vi.fn(),
        }}
      >
        <StudioShell
          available={["game", "targets"]}
          draft={draft}
          registry={localRegistry}
          source={source}
          stage="game"
          visible
          sandbox
          onStage={onStage}
          onOpenPlaytest={onOpenPlaytest}
        />
      </TourHostContext.Provider>
    );
  }
  const { rerender } = render(workspace(false, true, false));
  for (const [active, loading, launched] of [
    [false, true, false],
    [true, false, true],
  ] as const) {
    rerender(workspace(active, loading, launched));
    const jump = screen.getByRole("button", { name: "Jump to" });
    await user.keyboard("p{Control>}k{/Control}?g2");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(jump);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onStage).not.toHaveBeenCalled();
    expect(onOpenPlaytest).not.toHaveBeenCalled();
  }
  rerender(workspace(true, false, false));
  await user.click(screen.getByRole("button", { name: "Jump to" }));
  expect(
    await screen.findByRole("dialog", { name: "Jump to" }),
  ).toBeInTheDocument();
});

it("opens Playtest with bare P only when the normal control is eligible", async () => {
  const user = userEvent.setup();
  const draft = createStudioDraft(1, Number, "base");
  const onOpenPlaytest = vi.fn();
  const localRegistry: StudioRegistry<number> = {
    ...registry,
    playtest: () => <p>Playtest body</p>,
    editors: {
      game: { requires: [], View: () => <input aria-label="Draft field" /> },
    },
  };
  render(
    <StudioShell
      available={["game"]}
      draft={draft}
      registry={localRegistry}
      source={source}
      stage="game"
      visible
      onOpenPlaytest={onOpenPlaytest}
      onStage={() => undefined}
    />,
  );
  const field = screen.getByRole("textbox", { name: "Draft field" });
  await user.type(field, "p");
  expect(field).toHaveValue("p");
  field.blur();
  const print = new KeyboardEvent("keydown", {
    key: "p",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  fireEvent(window, print);
  expect(print.defaultPrevented).toBe(false);
  await user.keyboard("{Shift>}P{/Shift}{Alt>}p{/Alt}{Meta>}p{/Meta}");
  expect(onOpenPlaytest).not.toHaveBeenCalled();
  await user.keyboard("?");
  expect(
    await screen.findByRole("dialog", { name: "Keyboard shortcuts" }),
  ).toBeVisible();
  await user.keyboard("p{Escape}");
  act(() => draft.setPending(true, "game"));
  await user.keyboard("p");
  expect(onOpenPlaytest).not.toHaveBeenCalled();
  act(() => draft.setPending(false));
  await user.keyboard("p");
  expect(screen.getByText("Playtest body")).toBeVisible();
  await user.keyboard("p");
  expect(screen.getByText("Playtest body")).toBeVisible();
  expect(onOpenPlaytest).toHaveBeenCalledTimes(1);
});

it("preserves destination focus when a registered action opens another dialog", async () => {
  const user = userEvent.setup();
  const draft = createStudioDraft(1, Number, "base");
  function Workspace() {
    const [open, setOpen] = useState(false);
    const localRegistry: StudioRegistry<number> = {
      ...registry,
      editors: {
        game: {
          requires: [],
          View: () => <button type="button">Destination control</button>,
          actions: () => ({
            primary: { label: "Review settings", onClick: () => setOpen(true) },
            palette: [
              {
                label: "Focus destination",
                onClick: () =>
                  screen
                    .getByRole("button", { name: "Destination control" })
                    .focus(),
              },
            ],
          }),
        },
      },
    };
    return (
      <>
        <StudioShell
          available={["game"]}
          draft={draft}
          registry={localRegistry}
          source={source}
          stage="game"
          visible
          onStage={() => undefined}
        />
        <ConfirmDialog
          open={open}
          title="Review settings"
          description="Confirm draft settings."
          confirmLabel="Confirm"
          onCancel={() => setOpen(false)}
          onConfirm={() => setOpen(false)}
        />
      </>
    );
  }
  render(<Workspace />);
  await user.click(screen.getByRole("button", { name: "Jump to" }));
  await user.type(screen.getByRole("combobox"), "focus destination");
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Destination control" }),
    ).toHaveFocus(),
  );
  await user.click(screen.getByRole("button", { name: "Jump to" }));
  await user.type(screen.getByRole("combobox"), "review");
  await user.keyboard("{Enter}");
  await waitFor(() => {
    const dialog = screen.getByRole("alertdialog", { name: "Review settings" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
  });
  await user.tab();
  const dialog = screen.getByRole("alertdialog", { name: "Review settings" });
  expect(dialog).toContainElement(document.activeElement as HTMLElement);
});

const originalMatchMedia = Object.getOwnPropertyDescriptor(
  window,
  "matchMedia",
);
const originalVisualViewport = window.visualViewport;
const originalOffsetHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "offsetHeight",
);
const originalScrollHeight = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollHeight",
);
const originalInnerHeight = Object.getOwnPropertyDescriptor(
  window,
  "innerHeight",
);
const originalInnerWidth = Object.getOwnPropertyDescriptor(
  window,
  "innerWidth",
);

afterEach(() => {
  if (originalMatchMedia) {
    Object.defineProperty(window, "matchMedia", originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, "matchMedia");
  }
  Object.defineProperty(window, "visualViewport", {
    value: originalVisualViewport,
    configurable: true,
    writable: true,
  });
  if (originalOffsetHeight) {
    Object.defineProperty(
      HTMLElement.prototype,
      "offsetHeight",
      originalOffsetHeight,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
  }
  if (originalScrollHeight) {
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollHeight",
      originalScrollHeight,
    );
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
  }
  if (originalInnerHeight) {
    Object.defineProperty(window, "innerHeight", originalInnerHeight);
  }
  if (originalInnerWidth) {
    Object.defineProperty(window, "innerWidth", originalInnerWidth);
  }
  Object.defineProperty(window, "scrollY", {
    value: 0,
    configurable: true,
    writable: true,
  });
  window.localStorage.removeItem(STUDIO_PREFERENCES_STORAGE_KEY);
  window.localStorage.removeItem("emotiona:studio-rail-collapsed");
  resetPreferences();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function createMediaController(initialPhone: boolean) {
  let matches = initialPhone;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      get matches() {
        return query === phoneMediaQuery ? matches : false;
      },
      onchange: null,
      addEventListener: (
        type: string,
        listener: (event: MediaQueryListEvent) => void,
      ) => {
        if (type === "change") listeners.add(listener);
      },
      removeEventListener: (
        type: string,
        listener: (event: MediaQueryListEvent) => void,
      ) => {
        if (type === "change") listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    }),
  });
  return {
    setPhone(next: boolean) {
      matches = next;
      const event = {
        matches: next,
        media: phoneMediaQuery,
      } as MediaQueryListEvent;
      act(() => {
        for (const listener of listeners) listener(event);
      });
    },
  };
}

function shell(visible: boolean): ReactElement {
  return (
    <StudioShell
      available={[]}
      draft={createStudioDraft(1, Number, "base")}
      registry={registry}
      source={source}
      modes={[]}
      stage={undefined}
      visible={visible}
      onStage={() => undefined}
      exitButton={null}
    />
  );
}

it("reports save state, outdated estimates and unapplied input independently", () => {
  const draft = createStudioDraft(1, Number, "base");
  draft.recordEstimate(draft.revision.get());
  render(
    <StudioShell
      available={[]}
      draft={draft}
      registry={registry}
      source={source}
      modes={[]}
      stage={undefined}
      visible
      onStage={() => undefined}
      exitButton={null}
      saved
    />,
  );

  act(() => draft.edit("Change test draft", () => 2));
  expect(screen.getByText("Unsaved changes")).toBeVisible();
  expect(screen.getByText("Estimates stale")).toBeVisible();

  act(() => draft.markSaved(draft.revision.get().value));
  expect(screen.queryByText("Unsaved changes")).toBeNull();
  expect(screen.getByText("Saved")).toBeVisible();
  expect(screen.getByText("Estimates stale")).toBeVisible();

  act(() => draft.setPending(true, "game"));
  expect(screen.getByText("Unapplied changes")).toBeVisible();
  expect(screen.getByText("Saved")).toBeVisible();
  expect(screen.getByText("Estimates stale")).toBeVisible();

  act(() => draft.discardPending());
  expect(screen.queryByText("Unapplied changes")).toBeNull();
  expect(screen.getByText("Saved")).toBeVisible();

  act(() => draft.recordEstimate(draft.revision.get()));
  expect(screen.queryByText("Estimates stale")).toBeNull();
  expect(screen.getByText("Saved")).toBeVisible();
});

describe("navigation shell rail, phone offsets, and stage locking", () => {
  it("persists desktop rail collapse in localStorage, stays expanded in sandbox, and disables unavailable stages", async () => {
    const user = userEvent.setup();
    const { container, rerender, unmount } = render(
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    const main = container.querySelector("main.studio-shell");
    expect(main).not.toHaveClass("is-slim");
    expect(
      screen.getByRole("button", { name: /Optimize.*Unavailable/u }),
    ).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Collapse rail" }));
    expect(main).toHaveClass("is-slim");
    expect(window.localStorage.getItem("emotiona:studio-rail-collapsed")).toBe(
      "1",
    );
    expect(screen.getByRole("button", { name: "Expand rail" })).toBeVisible();

    // Sandbox forces rail expanded without overwriting stored preference.
    rerender(
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        sandbox
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    expect(main).not.toHaveClass("is-slim");
    expect(window.localStorage.getItem("emotiona:studio-rail-collapsed")).toBe(
      "1",
    );

    unmount();

    // Remounting outside sandbox restores collapsed rail from localStorage.
    const second = render(
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    expect(second.container.querySelector("main.studio-shell")).toHaveClass(
      "is-slim",
    );
    await user.click(screen.getByRole("button", { name: "Expand rail" }));
    expect(second.container.querySelector("main.studio-shell")).not.toHaveClass(
      "is-slim",
    );
    expect(window.localStorage.getItem("emotiona:studio-rail-collapsed")).toBe(
      "0",
    );
  });

  it("publishes scroll-padding and --studio-dock-offset only while visible and keeps PhoneStageBar in Playtest", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    const root = document.documentElement;
    const playtestRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["game", "targets"]),
      editors: {
        game: { requires: ["game"], View: () => <p>Game body</p> },
        targets: { requires: ["targets"], View: () => <p>Targets body</p> },
      },
      playtest: () => <p>Playtest body</p>,
    };
    const renderShell = (visible: boolean) => (
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={playtestRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible={visible}
        onStage={() => undefined}
        exitButton={null}
      />
    );

    const { rerender, unmount } = render(renderShell(true));
    expect(root.style.scrollPaddingTop).toBe("56px");
    expect(root.style.getPropertyValue("--studio-dock-offset")).toBe("");
    expect(root.style.scrollPaddingBottom).toBe("");

    media.setPhone(true);
    expect(root.style.getPropertyValue("--studio-dock-offset")).toContain(
      "64px",
    );
    expect(root.style.scrollPaddingBottom).toContain("safe-area-inset-bottom");

    // Phone Playtest keeps the bottom stage bar mounted so the member can jump to another stage.
    await user.click(screen.getByRole("button", { name: "Playtest" }));
    expect(screen.getByText("Playtest body")).toBeVisible();
    expect(
      screen.getByRole("navigation", { name: "Studio stages" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Game" }));

    rerender(renderShell(false));
    expect(root.style.scrollPaddingTop).toBe("");
    expect(root.style.getPropertyValue("--studio-dock-offset")).toBe("");
    expect(root.style.scrollPaddingBottom).toBe("");

    rerender(renderShell(true));
    expect(root.style.getPropertyValue("--studio-dock-offset")).toContain(
      "64px",
    );
    expect(root.style.scrollPaddingBottom).toContain("safe-area-inset-bottom");

    unmount();
    expect(root.style.scrollPaddingTop).toBe("");
    expect(root.style.getPropertyValue("--studio-dock-offset")).toBe("");
    expect(root.style.scrollPaddingBottom).toBe("");
  });

  it("locks result-only sections with a reason, redirects to Parameter Sweep / Readiness, waits while unsettled, and unlocks in sandbox", async () => {
    const user = userEvent.setup();
    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");

    // Pre-select a result-only section before entering Analyze without a run.
    studioRegistry.editors.analyze!.sections!.select(draft, "Distribution");
    const { rerender } = render(
      <StudioShell
        available={[
          "game",
          "targets",
          "optimize",
          "generate",
          "analyze",
          "export",
        ]}
        draft={draft}
        registry={studioRegistry}
        source={studioRegistry.sources[1]!}
        modes={studioRegistry.modes(initial)}
        stage="analyze"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    // Redirects to Parameter sweep with notice; result-only sections carry aria-disabled and reason.
    expect(
      screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
    ).toBeVisible();
    expect(
      screen.getByText("Generate or select a result first", {
        selector: '[role="status"]',
      }),
    ).toBeVisible();
    const overviewBtn = screen.getByRole("button", { name: "Overview" });
    expect(overviewBtn).toHaveAttribute("aria-disabled", "true");
    await user.click(overviewBtn);
    expect(
      screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
    ).toBeVisible();

    // Tour sandbox leaves locked sections open for tour steps.
    studioRegistry.editors.analyze!.sections!.select(draft, "Distribution");
    rerender(
      <StudioShell
        available={[
          "game",
          "targets",
          "optimize",
          "generate",
          "analyze",
          "export",
        ]}
        draft={draft}
        registry={studioRegistry}
        source={studioRegistry.sources[1]!}
        modes={studioRegistry.modes(initial)}
        stage="analyze"
        visible
        sandbox
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Overview" }),
    ).not.toHaveAttribute("aria-disabled", "true");
  });

  it("does not lock or redirect Analyze while a stored run selection is still settling", async () => {
    const owner = "settled-test-owner";
    const key = `emotiona:generation-results:${owner}`;
    const storedRun = {
      id: "1".repeat(32),
      inputDigest: "a".repeat(64),
      resultDigest: "b".repeat(64),
    };
    window.localStorage.setItem(
      key,
      JSON.stringify({ runs: [storedRun], selected: storedRun.id }),
    );
    let resolveJob!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveJob = resolve;
          }),
      ),
    );

    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    studioRegistry.editors.analyze!.sections!.select(draft, "Distribution");

    render(
      <GenerationSelectionProvider owner={owner} storage="persistent">
        <StudioShell
          available={[
            "game",
            "targets",
            "optimize",
            "generate",
            "analyze",
            "export",
          ]}
          draft={draft}
          registry={studioRegistry}
          source={studioRegistry.sources[1]!}
          modes={studioRegistry.modes(initial)}
          stage="analyze"
          visible
          onStage={() => undefined}
          exitButton={null}
        />
      </GenerationSelectionProvider>,
    );

    // While the stored run is still verifying (settled === false), Distribution stays active and unlocked.
    expect(
      screen.getByRole("heading", { name: "Distribution", level: 1 }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Overview" }),
    ).not.toHaveAttribute("aria-disabled", "true");

    // When verification fails (404), selection settles to null -> redirects to Parameter sweep.
    await act(async () => {
      resolveJob(new Response(null, { status: 404 }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
      ).toBeVisible();
    });
    expect(screen.getByRole("button", { name: "Overview" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    window.localStorage.removeItem(key);
  });

  it("preserves Distribution on Analyze and Package on Export during a delayed successful restore and shows loading/error states on Sessions and Features", async () => {
    const owner = "settled-ok-owner";
    const key = `emotiona:generation-results:${owner}`;
    const storedRun = {
      id: "2".repeat(32),
      inputDigest: "c".repeat(64),
      resultDigest: "d".repeat(64),
    };
    window.localStorage.setItem(
      key,
      JSON.stringify({ runs: [storedRun], selected: storedRun.id }),
    );
    let resolveAuth!: (response: Response) => void;
    let resolveEvidence!: (response: Response) => void;
    let authCalls = 0;
    const hashes = { snapshotHash: "a".repeat(64), runHash: "b".repeat(64) };
    const one = { numerator: "1", denominator: "1" };
    const zero = { numerator: "0", denominator: "1" };
    const sampleJob = {
      id: storedRun.id,
      state: "succeeded",
      cursor: 4,
      seedCount: 4,
      inputDigest: storedRun.inputDigest,
      snapshotHash: hashes.snapshotHash,
      expiresAt: 1_900_000_000,
      failure: null,
    };
    const sampleInput = {
      digest: storedRun.inputDigest,
      data: { driver: "lines-generation-v1", ...hashes, seedBudget: 4 },
    };
    const sampleResult = {
      digest: storedRun.resultDigest,
      data: {
        version: 1,
        driver: "lines-generation-v1",
        snapshotHash: hashes.snapshotHash,
        sourceJob: null,
        settings: { seedBudget: 4, maxRetained: 4 },
        allocation: { exacts: [], ranges: [] },
        pool: {
          searched: 4,
          seedBudget: 4,
          runHash: hashes.runHash,
          buckets: [
            {
              payout: "17000000",
              probability: one,
              diversity: {
                distinctSeeds: 1,
                grids: 1,
                patterns: 1,
                experiences: 1,
              },
              outcomes: [{ ordinal: 3, seed: [0, 0, 0, 1] }],
            },
          ],
          shortfalls: [],
          missingProbability: zero,
          assignedRtp: one,
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn((input: string | URL | Request) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        if (url.endsWith("/api/auth/me")) {
          authCalls += 1;
          if (authCalls === 1) {
            return new Promise<Response>((resolve) => {
              resolveAuth = resolve;
            });
          }
          return Promise.resolve(
            new Response(JSON.stringify({ username: owner, role: "member" }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url.endsWith(`/api/generation/jobs/${storedRun.id}`)) {
          return Promise.resolve(
            new Response(JSON.stringify(sampleJob), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
          );
        }
        if (url.endsWith(`/api/generation/jobs/${storedRun.id}/input`)) {
          return Promise.resolve(
            new Response(JSON.stringify(sampleInput.data), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                ETag: `"${storedRun.inputDigest}"`,
              },
            }),
          );
        }
        if (url.endsWith(`/api/generation/jobs/${storedRun.id}/result`)) {
          return Promise.resolve(
            new Response(JSON.stringify(sampleResult.data), {
              status: 200,
              headers: {
                "Content-Type": "application/json",
                ETag: `"${storedRun.resultDigest}"`,
              },
            }),
          );
        }
        if (url.endsWith(`/api/generation/jobs/${storedRun.id}/analysis`)) {
          return new Promise<Response>((resolve) => {
            resolveEvidence = resolve;
          });
        }
        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    studioRegistry.editors.analyze!.sections!.select(draft, "Distribution");
    studioRegistry.editors.export!.sections!.select(draft, "Package");

    const { rerender } = render(
      <GenerationSelectionProvider owner={owner} storage="persistent">
        <StudioShell
          available={[
            "game",
            "targets",
            "optimize",
            "generate",
            "analyze",
            "export",
          ]}
          draft={draft}
          registry={studioRegistry}
          source={studioRegistry.sources[1]!}
          modes={studioRegistry.modes(initial)}
          stage="analyze"
          visible
          onStage={() => undefined}
          exitButton={null}
        />
      </GenerationSelectionProvider>,
    );

    expect(
      screen.getByRole("heading", { name: "Distribution", level: 1 }),
    ).toBeVisible();

    await waitFor(() => expect(resolveAuth).toBeTypeOf("function"));
    await act(async () => {
      resolveAuth(
        new Response(JSON.stringify({ username: owner, role: "member" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
      await Promise.resolve();
    });

    // The shell renders its heading and nav before the lazy Analyze view has
    // mounted and requested evidence for the restored run.
    await waitFor(() => expect(resolveEvidence).toBeTypeOf("function"), {
      timeout: 5_000,
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Distribution" }),
      ).toHaveAttribute("aria-current", "page");
    });
    expect(
      screen.getByRole("heading", { name: "Distribution", level: 1 }),
    ).toBeVisible();

    // Finding 7: switch to Sessions while evidence is pending -> shows loading status, then on error shows alert + Retry analysis.
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sessions" }));
    await waitFor(() => {
      expect(screen.getByText("Loading generation evidence…")).toBeVisible();
    });
    await act(async () => {
      resolveEvidence(new Response("boom", { status: 500 }));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Retry analysis" }),
      ).toBeVisible();
    });
    // Also verify breakdown section (Features) shows error + Retry analysis rather than blank content.
    await user.click(screen.getByRole("button", { name: "Features" }));
    expect(
      screen.getByRole("button", { name: "Retry analysis" }),
    ).toBeVisible();
    // Parameter sweep remains usable independently of evidence failure.
    await user.click(screen.getByRole("button", { name: "Parameter sweep" }));
    expect(
      screen.getByRole("region", { name: "Parameter Sweep" }),
    ).toBeVisible();

    rerender(
      <GenerationSelectionProvider owner={owner} storage="persistent">
        <StudioShell
          available={[
            "game",
            "targets",
            "optimize",
            "generate",
            "analyze",
            "export",
          ]}
          draft={draft}
          registry={studioRegistry}
          source={studioRegistry.sources[1]!}
          modes={studioRegistry.modes(initial)}
          stage="export"
          visible
          onStage={() => undefined}
          exitButton={null}
        />
      </GenerationSelectionProvider>,
    );
    expect(
      screen.getByRole("heading", { name: "Package", level: 1 }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Package" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    window.localStorage.removeItem(key);
  });

  it("re-entering locked Analyze/Export opens Parameter sweep/Readiness even after Compare runs/PAR sheet, and redirects even with draft.pending", async () => {
    const user = userEvent.setup();
    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");

    function StatefulShell() {
      const [stage, setStage] = useState<Stage>("analyze");
      return (
        <GenerationSelectionProvider owner="locked-reentry" storage="memory">
          <StudioShell
            available={[
              "game",
              "targets",
              "optimize",
              "generate",
              "analyze",
              "export",
            ]}
            draft={draft}
            registry={studioRegistry}
            source={studioRegistry.sources[1]!}
            modes={studioRegistry.modes(initial)}
            stage={stage}
            visible
            onStage={setStage}
            exitButton={null}
          />
        </GenerationSelectionProvider>
      );
    }

    render(<StatefulShell />);
    expect(
      screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
    ).toBeVisible();

    // Switch to unlocked Compare runs, leave for Game, re-enter Analyze via rail -> resets to Parameter sweep.
    await user.click(screen.getByRole("button", { name: "Compare runs" }));
    expect(
      screen.getByRole("heading", { name: "Compare runs", level: 1 }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Game" }));
    await user.click(screen.getByRole("button", { name: "Analyze" }));
    expect(
      screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
    ).toBeVisible();

    // Same for Export -> PAR sheet -> Game -> Export resets to Readiness.
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(
      screen.getByRole("heading", { name: "Readiness", level: 1 }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "PAR sheet" }));
    expect(
      screen.getByRole("heading", { name: "PAR sheet", level: 1 }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Game" }));
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(
      screen.getByRole("heading", { name: "Readiness", level: 1 }),
    ).toBeVisible();

    // Leave an unapplied pending edit and enter locked Analyze -> pending edit survives AND Analyze opens Parameter sweep.
    await user.click(screen.getByRole("button", { name: "Game" }));
    act(() => {
      studioRegistry.editors.analyze!.sections!.select(draft, "Overview", {
        automatic: true,
      });
      draft.setPending(true, "game", () => undefined);
    });
    expect(draft.pending.get()).toBe(true);
    await user.click(screen.getByRole("button", { name: "Analyze" }));
    expect(
      screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
    ).toBeVisible();
    expect(draft.pending.get()).toBe(true);
    // Ordinary user click on Compare runs remains blocked while draft.pending is true.
    await user.click(screen.getByRole("button", { name: "Compare runs" }));
    expect(
      screen.getByRole("heading", { name: "Parameter sweep", level: 1 }),
    ).toBeVisible();
  });

  it("renders expanded rail tooltips in a portal outside the rail on hover and keyboard focus", async () => {
    const user = userEvent.setup();
    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");

    render(
      <GenerationSelectionProvider owner="tooltip-portal" storage="memory">
        <StudioShell
          available={[
            "game",
            "targets",
            "optimize",
            "generate",
            "analyze",
            "export",
          ]}
          draft={draft}
          registry={studioRegistry}
          source={studioRegistry.sources[1]!}
          modes={studioRegistry.modes(initial)}
          stage="analyze"
          visible
          onStage={() => undefined}
          exitButton={null}
        />
      </GenerationSelectionProvider>,
    );

    const rail = document.querySelector(".studio-shell-rail")!;
    const overviewBtn = screen.getByRole("button", { name: "Overview" });
    await user.hover(overviewBtn);
    const hoverTip = screen.getByRole("tooltip");
    expect(hoverTip).toHaveTextContent("Generate or select a result first");
    expect(rail.contains(hoverTip)).toBe(false);
    await user.unhover(overviewBtn);

    act(() => overviewBtn.focus());
    const focusTip = screen.getByRole("tooltip");
    expect(focusTip).toHaveTextContent("Generate or select a result first");
    expect(rail.contains(focusTip)).toBe(false);
  });

  it("guards dirty or pending personal draft edits when signing out from a tour sandbox", async () => {
    const user = userEvent.setup();
    const onSignOut = vi.fn();
    const realDraft = createStudioDraft(1, Number, "base");
    const sandboxDraft = createStudioDraft(1, Number, "base");
    act(() => realDraft.edit("Unsaved personal edit", () => 2));

    render(
      <StudioShell
        sandbox
        available={["game"]}
        draft={sandboxDraft}
        protectedDraft={realDraft}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        account={{
          username: "member",
          role: "member",
          onOpenAccount: () => undefined,
          onSignOut,
        }}
      />,
    );

    const accountBtn = screen.getByRole("button", {
      name: "Account menu (member)",
    });
    await user.click(accountBtn);
    await user.click(
      within(screen.getByRole("dialog", { name: "Account" })).getByRole(
        "button",
        { name: "Sign out" },
      ),
    );
    const confirm = screen.getByRole("alertdialog");
    expect(confirm).toBeVisible();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(onSignOut).not.toHaveBeenCalled();
    expect(realDraft.revision.get().value).toBe(2);
    expect(accountBtn).toHaveFocus();

    // Also guards pending-only personal draft edits.
    act(() => {
      realDraft.undo();
      realDraft.setPending(true, "game", () => undefined);
    });
    await user.click(accountBtn);
    await user.click(
      within(screen.getByRole("dialog", { name: "Account" })).getByRole(
        "button",
        { name: "Sign out" },
      ),
    );
    expect(screen.getByRole("alertdialog")).toBeVisible();
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(onSignOut).not.toHaveBeenCalled();
    expect(realDraft.pending.get()).toBe(true);
  });

  it("renders Account menu on desktop, Decision 37 rows on phone More sheet, and confirms Sign out when dirty", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    const onOpenAccount = vi.fn();
    const onOpenAccounts = vi.fn();
    const onSignOut = vi.fn();
    const draft = createStudioDraft(1, Number, "base");

    const { rerender } = render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
        account={{
          username: "rootuser",
          role: "root",
          onOpenAccount,
          onOpenAccounts,
          onSignOut,
        }}
        releaseVersion={<button type="button">v0.9.0 changelog</button>}
      />,
    );

    // Desktop Account menu shows username, role, release version, Your account, Accounts (root), Sign out.
    await user.click(
      screen.getByRole("button", { name: "Account menu (rootuser)" }),
    );
    const accountDialog = screen.getByRole("dialog", { name: "Account" });
    expect(within(accountDialog).getByText("rootuser")).toBeVisible();
    expect(within(accountDialog).getByText("Root account")).toBeVisible();
    expect(
      within(accountDialog).getByRole("button", { name: "v0.9.0 changelog" }),
    ).toBeVisible();
    expect(
      within(accountDialog).getByRole("button", { name: "Your account" }),
    ).toBeVisible();
    expect(
      within(accountDialog).getByRole("button", { name: "Accounts" }),
    ).toBeVisible();

    // Dirty draft confirms before signing out and restores focus to Account menu trigger on Cancel.
    const accountBtn = screen.getByRole("button", {
      name: "Account menu (rootuser)",
    });
    act(() => draft.edit("Unsaved change", () => 2));
    await user.click(
      within(accountDialog).getByRole("button", { name: "Sign out" }),
    );
    const confirm = screen.getByRole("alertdialog");
    expect(confirm).toBeVisible();
    await user.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(onSignOut).not.toHaveBeenCalled();
    expect(accountBtn).toHaveFocus();

    // Confirming invokes onSignOut.
    await user.click(accountBtn);
    await user.click(
      within(screen.getByRole("dialog", { name: "Account" })).getByRole(
        "button",
        { name: "Sign out" },
      ),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Discard and sign out",
      }),
    );
    expect(onSignOut).toHaveBeenCalledTimes(1);

    // Phone More sheet shows Decision 37 rows and restores focus to More on dirty Sign out cancel.
    media.setPhone(true);
    const moreBtn = screen.getByRole("button", { name: "More" });
    await user.click(moreBtn);
    const moreSheet = screen.getByRole("dialog", { name: "Status test" });
    expect(
      within(moreSheet).getByRole("button", { name: "Your account" }),
    ).toBeVisible();
    expect(
      within(moreSheet).getByRole("button", { name: "Accounts" }),
    ).toBeVisible();
    expect(
      within(moreSheet).getByRole("button", { name: "v0.9.0 changelog" }),
    ).toBeVisible();
    const phoneSignOut = within(moreSheet).getByRole("button", {
      name: "Sign out",
    });
    expect(phoneSignOut).toBeVisible();
    await user.click(phoneSignOut);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(moreBtn).toHaveFocus();

    // Non-root member hides Accounts on phone More sheet.
    rerender(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
        account={{
          username: "memberuser",
          role: "member",
          onOpenAccount,
          onSignOut,
        }}
        releaseVersion={<button type="button">v0.9.0 changelog</button>}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(
      within(screen.getByRole("dialog", { name: "Status test" })).getByRole(
        "button",
        { name: "Your account" },
      ),
    ).toBeVisible();
    expect(
      within(screen.getByRole("dialog", { name: "Status test" })).queryByRole(
        "button",
        { name: "Accounts" },
      ),
    ).toBeNull();
  });
});

describe("reactive <= 640px breakpoint transitions", () => {
  const fullRegistry: StudioRegistry<number> = {
    capabilities: new Set(["game", "targets"]),
    decode: Number,
    modes: () => [],
    sources: [source],
    editors: {
      game: { requires: ["game"], View: () => <p>Game body</p> },
      targets: { requires: ["targets"], View: () => <p>Targets body</p> },
    },
    panels: {
      inspector: () => <p>Inspector body</p>,
      math: () => <p>Math body</p>,
    },
  };

  it("closes an inline panel on desktop->phone, opens an active sheet panel inline on phone->desktop, and closes More", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    render(
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={fullRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    // Desktop starts with Inspector open inline.
    expect(
      screen.getByRole("complementary", { name: "Inspector" }),
    ).toBeVisible();

    // Crossing desktop -> phone closes inline panel without springing a modal.
    media.setPhone(true);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    // Open More and cross phone -> desktop: closes sheet, no inline panel.
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("dialog")).toBeVisible();
    const main = screen.getByRole("main", { hidden: true });
    expect(main).toHaveAttribute("inert");

    media.setPhone(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(main).not.toHaveAttribute("inert");

    // Cross back to phone, open Math inside sheet, then cross phone -> desktop: opens Math inline.
    media.setPhone(true);
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Inspector" }));
    await user.click(screen.getByRole("tab", { name: "Math" }));
    expect(screen.getByRole("dialog", { name: "Math" })).toBeVisible();

    media.setPhone(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(main).not.toHaveAttribute("inert");
    expect(screen.getByRole("complementary", { name: "Math" })).toBeVisible();
  });

  it("preserves focus on the matching visible stage button when crossing the 640px breakpoint", () => {
    const media = createMediaController(false);
    render(
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={fullRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    const desktopTargets = screen.getByRole("button", { name: "Targets" });
    act(() => desktopTargets.focus());
    expect(desktopTargets).toHaveFocus();

    media.setPhone(true);
    const phoneTargets = screen.getByRole("button", { name: "Targets" });
    expect(phoneTargets).not.toBe(desktopTargets);
    expect(phoneTargets).toHaveFocus();

    media.setPhone(false);
    const restoredDesktopTargets = screen.getByRole("button", {
      name: "Targets",
    });
    expect(restoredDesktopTargets).toHaveFocus();
  });

  it("clears inline-panel pending state instead of stranding the user when crossing desktop to phone", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    const draft = createStudioDraft(1, Number, "base");
    draft.edit("Initial change", () => 2);
    const discarded = vi.fn();
    const pendingRegistry: StudioRegistry<number> = {
      ...fullRegistry,
      panels: {
        inspector: ({ draft: panelDraft }) => (
          <button
            type="button"
            onClick={() => panelDraft.setPending(true, "game", discarded)}
          >
            Start panel edit
          </button>
        ),
        math: () => <p>Math body</p>,
      },
    };

    render(
      <StudioShell
        available={["game", "targets"]}
        draft={draft}
        registry={pendingRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Start panel edit" }));
    expect(draft.pending.get()).toBe(true);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();

    // Rotate / resize from desktop (e.g., 844x390 landscape) to phone (390x844 portrait).
    media.setPhone(true);
    expect(discarded).toHaveBeenCalledTimes(1);
    expect(draft.pending.get()).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Inspector" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Close menu" }));

    // Rotating back to desktop leaves desktop panel buttons enabled and usable.
    media.setPhone(false);
    expect(screen.getByRole("button", { name: "Inspector" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
  });
});

describe("phone inspector sheet, pending-edit lock and Issues badge", () => {
  function PendingInspector({ draft }: EditorProps<number>) {
    const pending = draft.pending.get();
    return (
      <div>
        <p>Inspector detail</p>
        <button
          type="button"
          onClick={() => draft.setPending(true, "game", () => undefined)}
        >
          Start edit
        </button>
        <button
          type="button"
          onClick={() => draft.setPending(false)}
          disabled={!pending}
        >
          Apply edit
        </button>
      </div>
    );
  }

  function GameEditor({ inspect }: EditorProps<number>) {
    return (
      <button
        type="button"
        onClick={() => inspect({ kind: "symbol", id: "amber" })}
      >
        Inspect Amber
      </button>
    );
  }

  it("navigates the modal sheet, restores focus, opens directly on inspect, and locks dismissal while edits are pending", async () => {
    const user = userEvent.setup();
    createMediaController(true);
    const draft = createStudioDraft(1, Number, "base");
    const sheetRegistry: StudioRegistry<number> = {
      capabilities: new Set(["game"]),
      decode: Number,
      modes: () => [],
      sources: [source],
      editors: {
        game: { requires: ["game"], View: GameEditor },
      },
      panels: {
        inspector: PendingInspector,
        preview: () => <p>Preview detail</p>,
        jobs: () => <p>Jobs detail</p>,
      },
      panelCapabilities: {
        jobs: ["missing-capability"],
      },
    };

    render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={sheetRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    const main = screen.getByRole("main");
    const moreButton = screen.getByRole("button", { name: "More" });
    expect(moreButton).toHaveAttribute("aria-haspopup", "dialog");

    // Open the inspector via More, check capabilities, then switch tabs.
    await user.click(moreButton);
    await user.click(screen.getByRole("button", { name: "Inspector" }));
    expect(screen.getByRole("dialog", { name: "Inspector" })).toBeVisible();
    expect(main).toHaveAttribute("inert");
    expect(screen.getByRole("tab", { name: "Jobs" })).toBeDisabled();

    await user.click(screen.getByRole("tab", { name: "Preview" }));
    expect(screen.getByRole("dialog", { name: "Preview" })).toBeVisible();
    expect(screen.getByText("Preview detail")).toBeVisible();

    await user.click(screen.getByRole("tab", { name: "Inspector" }));
    expect(screen.getByRole("tab", { name: "Inspector" })).toHaveFocus();

    // Escape closes the sheet and restores focus to the More button.
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(main).not.toHaveAttribute("inert");
    expect(moreButton).toHaveFocus();

    // Triggering inspect() from the stage editor opens directly to Inspector.
    await user.click(screen.getByRole("button", { name: "Inspect Amber" }));
    expect(screen.getByRole("dialog", { name: "Inspector" })).toBeVisible();
    expect(screen.getByRole("tab", { name: "Inspector" })).toHaveFocus();

    // Pending edits allow tab changes but lock dismissal.
    await user.click(screen.getByRole("button", { name: "Start edit" }));
    await user.click(screen.getByRole("tab", { name: "Preview" }));
    await user.click(screen.getByRole("tab", { name: "Inspector" }));
    expect(screen.getByRole("button", { name: "Done" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "Inspector" })).toBeVisible();

    // Applying unlocks dismissal and returns focus to the selected row.
    await user.click(screen.getByRole("button", { name: "Apply edit" }));
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Inspect Amber" }),
      ).toHaveFocus(),
    );
  });

  it("closes the phone inspector sheet when a panel navigates to another stage", async () => {
    const user = userEvent.setup();
    createMediaController(true);
    const onStage = vi.fn();
    const navRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["game", "targets"]),
      editors: {
        game: { requires: ["game"], View: () => <p>Game body</p> },
        targets: { requires: ["targets"], View: () => <p>Targets body</p> },
      },
      panels: {
        inspector: ({ openStage }) => (
          <button type="button" onClick={() => openStage("targets")}>
            Open Targets
          </button>
        ),
      },
    };
    render(
      <StudioShell
        available={["game", "targets"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={navRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={onStage}
        exitButton={null}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Inspector" }));
    await user.click(screen.getByRole("button", { name: "Open Targets" }));
    expect(onStage).toHaveBeenCalledWith("targets");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
  });

  it("disables the phone inspector trigger while a main-stage edit is pending so the user is never trapped", async () => {
    const user = userEvent.setup();
    createMediaController(true);
    const draft = createStudioDraft(1, Number, "base");
    const stageEditRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["game"]),
      editors: {
        game: {
          requires: ["game"],
          View: ({ draft: stageDraft }) => (
            <div>
              <button
                type="button"
                onClick={() => stageDraft.setPending(true, "game")}
              >
                Start stage edit
              </button>
              <button
                type="button"
                onClick={() => stageDraft.setPending(false)}
              >
                Finish stage edit
              </button>
            </div>
          ),
        },
      },
      panels: {
        inspector: () => <p>Inspector</p>,
      },
    };

    render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={stageEditRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Inspector" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Close menu" }));

    await user.click(screen.getByRole("button", { name: "Start stage edit" }));
    await user.click(screen.getByRole("button", { name: "More" }));
    expect(screen.getByRole("button", { name: "Inspector" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Close menu" }));

    await user.click(screen.getByRole("button", { name: "Finish stage edit" }));
    await user.click(screen.getByRole("button", { name: "More" }));
    const panelsButton = screen.getByRole("button", { name: "Inspector" });
    expect(panelsButton).toBeEnabled();
    await user.click(panelsButton);
    expect(screen.getByRole("dialog", { name: "Inspector" })).toBeVisible();
  });

  it("keeps focus inside an open phone sheet panel when draft pending state changes", async () => {
    const user = userEvent.setup();
    createMediaController(true);
    const draft = createStudioDraft(1, Number, "base");
    function FocusableInspector({ draft: d }: EditorProps<number>) {
      return (
        <div>
          <select aria-label="Optimizer control" defaultValue="Auto">
            <option>Auto</option>
          </select>
          <button
            type="button"
            onClick={() => {
              d.setPending(false);
              document
                .querySelector<HTMLSelectElement>(
                  'select[aria-label="Optimizer control"]',
                )
                ?.focus();
            }}
          >
            Set automatic
          </button>
        </div>
      );
    }
    const focusRegistry: StudioRegistry<number> = {
      ...registry,
      panels: { inspector: FocusableInspector },
    };
    render(
      <StudioShell
        available={[]}
        draft={draft}
        registry={focusRegistry}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    await user.click(screen.getByRole("button", { name: "Inspector" }));
    act(() => draft.setPending(true, "game"));
    await user.click(screen.getByRole("button", { name: "Set automatic" }));
    expect(screen.getByLabelText("Optimizer control")).toHaveFocus();
  });

  it("shows the Issues badge only when the Issues panel is registered and issueCount > 0", async () => {
    const user = userEvent.setup();
    createMediaController(true);
    const draft = createStudioDraft(1, Number, "base");

    // Issues panel registered with count > 0 (reactive to draft edits).
    const withIssues: StudioRegistry<number> = {
      ...registry,
      panels: {
        inspector: () => <p>Inspector</p>,
        issues: () => <p>Issues</p>,
      },
      issueCount: (current) => current.revision.get().value,
    };

    const { rerender } = render(
      <StudioShell
        available={[]}
        draft={draft}
        registry={withIssues}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    await user.click(screen.getByRole("button", { name: "More" }));
    const sheet = screen.getByRole("dialog", { name: "Status test" });
    expect(
      within(sheet).getByRole("button", { name: "Inspector, 1 issue" }),
    ).toBeVisible();

    act(() => draft.edit("Add issues", () => 3));
    expect(
      within(sheet).getByRole("button", { name: "Inspector, 3 issues" }),
    ).toBeVisible();

    // Zero issues omits badge.
    act(() => draft.edit("Resolve issues", () => 0));
    expect(
      within(sheet).getByRole("button", { name: "Inspector" }),
    ).toBeVisible();

    // Issues panel unregistered omits badge even if issueCount returns > 0.
    act(() => draft.edit("Add issue back", () => 2));
    rerender(
      <StudioShell
        available={[]}
        draft={draft}
        registry={{
          ...withIssues,
          panels: { inspector: () => <p>Inspector</p> },
        }}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    expect(
      within(sheet).getByRole("button", { name: "Inspector" }),
    ).toBeVisible();
  });
});

describe("Help and Return focus restoration across desktop and phone states", () => {
  it("restores focus to Help and menu triggers across desktop and phone states", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    const hostRegistry: StudioRegistry<number> = {
      capabilities: new Set(["game"]),
      decode: Number,
      modes: () => [],
      contextualHelp: true,
      sources: [source],
      editors: {
        game: {
          requires: ["game"],
          View: ({ draft }) => (
            <button
              type="button"
              onClick={() => draft.edit("Dirty draft", (value) => value + 1)}
            >
              Make dirty
            </button>
          ),
        },
      },
      panels: { inspector: () => <p>Inspector</p> },
    };

    render(<StudioHost registry={hostRegistry} viewer="focus-restore-test" />);
    await user.click(screen.getByRole("button", { name: "Start status test" }));
    await user.click(screen.getByRole("button", { name: "Make dirty" }));

    // Desktop: Tour in top bar, Studio home in Game menu.
    const help = screen.getByRole("button", { name: "Tour" });
    await user.click(help);
    expect(screen.getByRole("dialog", { name: "Tour" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(help).toHaveFocus();

    const gameMenuBtn = screen.getByRole("button", { name: "Status test" });
    await user.click(gameMenuBtn);
    await user.click(screen.getByRole("button", { name: "Studio home" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(gameMenuBtn).toHaveFocus();

    // Phone: Tour and Studio home inside More sheet restore focus cleanly to More.
    media.setPhone(true);
    const moreBtn = screen.getByRole("button", { name: "More" });
    await user.click(moreBtn);
    await user.click(screen.getByRole("button", { name: "Tour" }));
    expect(screen.getByRole("dialog", { name: "Tour" })).toBeVisible();
    await user.keyboard("{Escape}");
    expect(moreBtn).toHaveFocus();

    await user.click(moreBtn);
    await user.click(screen.getByRole("button", { name: "Studio home" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(moreBtn).toHaveFocus();
  });
});

describe("StageInspector portal contract, and inspector isolation", () => {
  it("persists uncommitted draft.pending input across stage switches and capability rollbacks", async () => {
    const user = userEvent.setup();
    const draft = createStudioDraft(1, Number, "base");

    function OptimizeWithInspector({ draft: d }: EditorProps<number>) {
      const [note, setNote] = useState("initial");
      return (
        <div>
          <p>Optimize main</p>
          <StageInspector title="Optimize inspector">
            <label>
              Pending note
              <input
                aria-label="Pending note"
                value={note}
                onChange={(event) => {
                  setNote(event.target.value);
                  d.setPending(true, "optimize", () => setNote("initial"));
                }}
              />
            </label>
          </StageInspector>
        </div>
      );
    }

    function GameWithFallback() {
      return <p>Game main</p>;
    }

    function makeShell(
      stage: "optimize" | "game" | undefined,
      available: readonly ("optimize" | "game")[],
    ) {
      const customRegistry: StudioRegistry<number> = {
        capabilities: new Set(available),
        decode: Number,
        modes: () => [],
        sources: [source],
        editors: {
          game: { requires: ["game"], View: GameWithFallback },
          optimize: { requires: ["optimize"], View: OptimizeWithInspector },
        },
        panels: {
          inspector: () => <p>Fallback inspector</p>,
          preview: () => <p>Preview body</p>,
        },
      };
      return (
        <StudioShell
          available={available}
          draft={draft}
          registry={customRegistry}
          source={source}
          modes={[]}
          stage={stage}
          visible
          onStage={() => undefined}
          exitButton={null}
        />
      );
    }

    const { rerender } = render(makeShell("optimize", ["game", "optimize"]));
    const aside = screen.getByRole("complementary", {
      name: "Optimize inspector",
    });
    expect(aside).toBeVisible();
    expect(screen.queryByText("Fallback inspector")).not.toBeVisible();

    const input = within(aside).getByRole("textbox", { name: "Pending note" });
    await user.clear(input);
    await user.type(input, "unapplied edit");
    expect(draft.pending.get()).toBe(true);

    // Switch stage to game while pending: Optimize portal stays mounted hidden,
    // Game shows its fallback inspector without being hijacked by hidden Optimize.
    act(() => {
      flushSync(() => {
        rerender(makeShell("game", ["game", "optimize"]));
      });
    });
    expect(
      screen.getByText("Return to Optimize to finish the unapplied edit."),
    ).toBeVisible();
    expect(screen.getByText("Fallback inspector")).toBeVisible();
    expect(input).not.toBeVisible();
    expect(input).toHaveValue("unapplied edit");

    // Capability rollback withdraws Optimize: input survives until discarded.
    act(() => {
      flushSync(() => {
        rerender(makeShell("game", ["game"]));
      });
    });
    expect(
      screen.getByRole("button", { name: "Discard unapplied Optimize input" }),
    ).toBeVisible();
    expect(input).toHaveValue("unapplied edit");

    await user.click(
      screen.getByRole("button", { name: "Discard unapplied Optimize input" }),
    );
    expect(draft.pending.get()).toBe(false);
    expect(input).toHaveValue("initial");
  });

  it("throws when two concurrent StageInspector instances mount for the same stage", () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    function DoubleInspectorStage() {
      return (
        <>
          <StageInspector>
            <p>First</p>
          </StageInspector>
          <StageInspector>
            <p>Second</p>
          </StageInspector>
        </>
      );
    }
    const doubleRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["optimize"]),
      editors: {
        optimize: { requires: ["optimize"], View: DoubleInspectorStage },
      },
      panels: { inspector: () => null },
    };
    expect(() =>
      render(
        <StudioShell
          available={["optimize"]}
          draft={createStudioDraft(1, Number, "base")}
          registry={doubleRegistry}
          source={source}
          modes={[]}
          stage="optimize"
          visible
          onStage={() => undefined}
          exitButton={null}
        />,
      ),
    ).toThrow(/Duplicate <StageInspector> mounted for stage "optimize"/u);
    consoleError.mockRestore();
  });

  it("prevents Game-inspector bleed on non-Game stages", () => {
    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    draft.select({ kind: "symbol", id: "diamond" });
    for (const stage of [
      "optimize",
      "generate",
      "analyze",
      "export",
    ] as const) {
      const { container, unmount } = render(
        <LinesInspector
          draft={draft}
          stage={stage}
          available={["game", "targets", stage]}
          inspect={draft.select}
          openStage={() => undefined}
        />,
      );
      expect(within(container).getByText("Game summary")).toBeVisible();
      expect(within(container).queryByText("Diamond")).toBeNull();
      unmount();
    }
  });

  for (const phone of [false, true]) {
    it(`keeps an unapplied portal edit across tabs on ${phone ? "phone" : "desktop"}`, async () => {
      const user = userEvent.setup();
      createMediaController(phone);
      function AnalyzeStage({ draft }: EditorProps<number>) {
        const { openInspector } = useStageInspector();
        return (
          <>
            <button onClick={openInspector}>Select sample</button>
            <StageInspector title="Analyze inspector">
              <input
                aria-label="Sample"
                onChange={() =>
                  draft.setPending(true, "analyze", () => undefined)
                }
              />
              <button onClick={() => draft.setPending(false)}>Apply</button>
            </StageInspector>
          </>
        );
      }
      const draft = createStudioDraft(1, Number, "base");
      render(
        <StudioShell
          available={["analyze"]}
          draft={draft}
          registry={{
            ...registry,
            editors: { analyze: { requires: [], View: AnalyzeStage } },
            panels: {
              inspector: () => <p>Fallback</p>,
              preview: () => <p>Preview content</p>,
            },
          }}
          source={source}
          stage="analyze"
          visible
          onStage={() => undefined}
        />,
      );
      const opener = screen.getByRole("button", { name: "Select sample" });
      await user.click(opener);
      await user.type(screen.getByLabelText("Sample"), "unfinished");
      await user.click(screen.getByRole("tab", { name: "Preview" }));
      expect(screen.getByText("Preview content")).toBeVisible();
      expect(screen.getByLabelText("Sample")).not.toBeVisible();
      await user.keyboard("{ArrowLeft}");
      expect(screen.getByRole("tab", { name: "Inspector" })).toHaveFocus();
      expect(screen.getByLabelText("Sample")).toHaveValue("unfinished");
      expect(draft.pending.get()).toBe(true);
      await user.click(screen.getByRole("button", { name: "Apply" }));
      if (phone) {
        await user.click(screen.getByRole("button", { name: "Done" }));
        await waitFor(() => expect(opener).toHaveFocus());
      }
    });
  }

  it("updates live actions and withdraws both registered and default actions with the stage", () => {
    const draft = createStudioDraft(1, Number, "base");
    const actions = vi.fn(() => ({
      primary: { label: draft.selection.get()?.id ?? "Pick", onClick: vi.fn() },
      running: draft.mode.get() === "running",
    }));
    const ui = (game: boolean, declared: boolean) => (
      <StudioShell
        available={game ? ["game", "targets"] : ["targets"]}
        draft={draft}
        registry={{
          ...registry,
          contextualHelp: true,
          editors: {
            game: {
              requires: [],
              View: () => null,
              ...(declared && { actions }),
            },
          },
        }}
        source={source}
        stage="game"
        visible
        onStage={() => undefined}
      />
    );
    const { rerender } = render(ui(true, true));
    expect(screen.getByRole("button", { name: "Pick" })).toHaveClass(
      "button-primary",
    );
    act(() => draft.select({ kind: "symbol", id: "Diamond" }));
    const button = screen.getByRole("button", { name: "Diamond" });
    act(() => draft.setMode("running"));
    expect(button).toHaveClass("button-secondary");
    act(() => draft.setPending(true, "game"));
    expect(button).toBeDisabled();
    act(() => draft.setPending(false));
    actions.mockClear();
    rerender(ui(false, true));
    expect(actions).not.toHaveBeenCalled();
    expect(button).not.toBeInTheDocument();
    rerender(ui(true, false));
    expect(
      screen.getByRole("button", { name: "Continue to Targets" }),
    ).toBeEnabled();
    rerender(ui(false, false));
    expect(
      screen.queryByRole("button", { name: "Continue to Targets" }),
    ).toBeNull();
  });

  it("opens the first permitted panel and returns keyboard focus on guarded reopen", async () => {
    const user = userEvent.setup();
    const draft = createStudioDraft(1, Number, "base");
    render(
      <StudioShell
        draft={draft}
        stage="game"
        available={["game"]}
        source={source}
        visible
        onStage={() => undefined}
        registry={{
          ...registry,
          panels: { inspector: () => null, math: () => <p>Math details</p> },
          panelCapabilities: { inspector: ["missing"] },
        }}
      />,
    );
    expect(screen.getByText("Math details")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close Math" }));
    const reopen = screen.getByRole("button", { name: "Math" });
    expect(reopen).toHaveFocus();
    act(() => draft.setPending(true, "game"));
    expect(reopen).toBeDisabled();
    act(() => draft.setPending(false));
    const finish = vi.spyOn(draft, "finishEdit");
    reopen.focus();
    await user.keyboard("{Enter}");
    expect(finish).toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "Math" })).toHaveFocus();
  });

  it("preserves the actual editor input when an open phone sheet becomes a column", async () => {
    const media = createMediaController(true);
    const user = userEvent.setup();
    const draft = createStudioDraft(1, Number, "base");
    function Editor() {
      const [text, setText] = useState("");
      return (
        <input
          aria-label="Draft input"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            draft.setPending(true, "game");
          }}
        />
      );
    }
    render(
      <StudioShell
        draft={draft}
        stage="game"
        available={["game"]}
        source={source}
        visible
        onStage={() => undefined}
        registry={{
          ...registry,
          editors: {
            game: {
              requires: [],
              View: ({ inspect }) => (
                <button onClick={() => inspect({ kind: "symbol", id: "a" })}>
                  Pick row
                </button>
              ),
            },
          },
          panels: { inspector: Editor },
        }}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Pick row" }));
    await user.type(screen.getByLabelText("Draft input"), "unfinished");
    media.setPhone(false);
    const column = screen.getByRole("complementary");
    expect(within(column).getByLabelText("Draft input")).toHaveValue(
      "unfinished",
    );
    expect(draft.pending.get()).toBe(true);
  });

  it("returns to a tapped row without browser focus and falls back when it disappears", async () => {
    createMediaController(true);
    const user = userEvent.setup();
    const draft = createStudioDraft(1, Number, "base");
    function StageView({ inspect }: EditorProps<number>) {
      const [removed, setRemoved] = useState(false);
      return (
        <>
          {!removed && (
            <button onClick={() => inspect({ kind: "symbol", id: "a" })}>
              Tapped row
            </button>
          )}
          <button
            onClick={() => {
              setRemoved(true);
              inspect({ kind: "symbol", id: "b" });
            }}
            hidden={removed}
          >
            Remove opener
          </button>
        </>
      );
    }
    render(
      <StudioShell
        draft={draft}
        stage="game"
        available={["game"]}
        source={source}
        visible
        onStage={() => undefined}
        registry={{
          ...registry,
          editors: { game: { requires: [], View: StageView } },
          panels: {
            inspector: () => null,
            preview: ({ inspect }) => (
              <button onClick={() => inspect({ kind: "symbol", id: "b" })}>
                Inspect from Preview
              </button>
            ),
          },
        }}
      />,
    );
    const row = screen.getByText("Tapped row");
    fireEvent.click(row);
    await user.click(screen.getByRole("tab", { name: "Preview" }));
    await user.click(screen.getByText("Inspect from Preview"));
    expect(screen.getByRole("tab", { name: "Inspector" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(row).toHaveFocus());
    fireEvent.click(screen.getByText("Remove opener"));
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "More" })).toHaveFocus(),
    );
  });

  it("marks a header with a status chip and renders it after the subtitle", () => {
    createMediaController(false);
    render(
      <StudioShell
        available={["game"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={{
          ...registry,
          stageSubtitle: () => "Orchard",
          editors: {
            game: {
              requires: [],
              View: () => null,
              heading: () => ({ status: <span>Not checked</span> }),
            },
          },
        }}
        source={source}
        stage="game"
        visible
        onStage={() => undefined}
      />,
    );
    const status = screen.getByText("Not checked").parentElement;
    expect(status).toHaveClass("studio-shell-shead-status");
    expect(status?.previousElementSibling).toHaveTextContent("Orchard");
    expect(status?.closest(".studio-shell-shead")).toHaveAttribute(
      "data-status",
      "true",
    );
  });

  it("refreshes registered actions and the subtitle without editing the draft", async () => {
    const media = createMediaController(false);
    const draft = createStudioDraft(1, Number, "base");
    const ready = signal(false);
    const revision = draft.revision.get();
    render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={{
          ...registry,
          stageSubtitle: () => (ready.get() ? "Search complete" : "Searching"),
          editors: {
            game: {
              requires: [],
              View: () => null,
              actionState: () => ready,
              scrollWorkspace: true,
              heading: () =>
                ready.get()
                  ? {
                      badge: "Verified",
                      badgeTone: "good",
                      inspectorAction: {
                        label: "Inspect search",
                        onClick: vi.fn(),
                      },
                    }
                  : undefined,
              actions: () => ({
                primary: {
                  label: ready.get() ? "Apply result" : "Stop search",
                  onClick: vi.fn(),
                },
                running: !ready.get(),
              }),
            },
          },
        }}
        source={source}
        stage="game"
        visible
        onStage={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "Stop search" })).toHaveClass(
      "button-secondary",
    );
    expect(screen.getByText("Searching")).toBeVisible();
    await act(async () => {
      await Promise.resolve();
      ready.set(true);
    });
    expect(screen.getByRole("button", { name: "Apply result" })).toHaveClass(
      "button-primary",
    );
    expect(screen.getByText("Search complete")).toBeVisible();
    expect(screen.getByText("Verified")).toHaveClass("ui-chip-good");
    expect(
      screen.getByRole("button", { name: "Inspect search" }),
    ).toBeVisible();
    media.setPhone(true);
    expect(screen.getByText("Verified")).toBeVisible();
    expect(screen.queryByText("Search complete")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Inspect search" }),
    ).toBeVisible();
    expect(draft.revision.get()).toBe(revision);
    expect(draft.selection.get()).toBeNull();
  });

  it("places registered actions in one slot and leaves running work unfilled", async () => {
    const media = createMediaController(false);
    const user = userEvent.setup();
    const stop = vi.fn();
    const draft = createStudioDraft(1, Number, "base");
    const renderStage = (running: boolean) => (
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={{
          ...registry,
          editors: {
            game: {
              requires: [],
              View: () => null,
              actions: () => ({
                primary: { label: "Run", onClick: vi.fn() },
                accessory: ({ phone, disabled }) => (
                  <button type="button" disabled={disabled}>
                    {phone ? "Phone settings" : "Desktop settings"}
                  </button>
                ),
                running,
                secondary: [
                  { label: "Stop", onClick: stop },
                  { label: "Reset", onClick: vi.fn() },
                ],
              }),
            },
          },
        }}
        source={source}
        stage="game"
        visible
        onStage={() => undefined}
      />
    );
    const { rerender, container } = render(renderStage(false));
    expect(screen.getByRole("button", { name: "Run" })).toHaveClass(
      "button-primary",
    );
    expect(screen.getByRole("button", { name: "Reset" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Desktop settings" }),
    ).toBeEnabled();
    media.setPhone(true);
    rerender(renderStage(true));
    expect(container.querySelector(".button-primary")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Phone settings" }),
    ).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Stage actions" }));
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledOnce();
    act(() => draft.setPending(true, "game"));
    expect(
      screen.getByRole("button", { name: "Phone settings" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run" })).toBeDisabled();
  });

  it("portals StageInspector into InspectorSheet via openInspector and locks dismissal while pending", async () => {
    const user = userEvent.setup();
    createMediaController(true);
    const draft = createStudioDraft(1, Number, "base");

    function MobileStage({ draft: d }: EditorProps<number>) {
      const { openInspector, closeInspector } = useStageInspector();
      const [explicitFocus, setExplicitFocus] = useState(false);
      return (
        <div>
          <button
            type="button"
            onClick={(event) => {
              setExplicitFocus(event.detail === 0);
              openInspector();
            }}
          >
            Inspect detail
          </button>
          <StageInspector title="Stage details">
            <p>Portaled mobile body</p>
            <div data-inspector-focus-request={explicitFocus ? "" : undefined}>
              <button type="button" data-inspector-entry="" disabled>
                Disabled entry
              </button>
              <div hidden>
                <button type="button" data-inspector-entry="">
                  Hidden entry
                </button>
              </div>
              <button type="button" data-inspector-entry="">
                Edit detail
              </button>
            </div>
            <button
              type="button"
              onClick={() => d.setPending(true, "optimize")}
            >
              Mark pending
            </button>
            <button type="button" onClick={() => d.setPending(false)}>
              Clear pending
            </button>
            <button type="button" onClick={closeInspector}>
              Close from stage
            </button>
          </StageInspector>
        </div>
      );
    }

    const mobileRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["optimize"]),
      editors: {
        optimize: { requires: ["optimize"], View: MobileStage },
      },
      panels: { inspector: () => <p>Fallback</p> },
    };

    render(
      <StudioShell
        available={["optimize"]}
        draft={draft}
        registry={mobileRegistry}
        source={source}
        modes={[]}
        stage="optimize"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Inspect detail" }));
    const dialog = screen.getByRole("dialog", { name: "Stage details" });
    expect(dialog).toBeVisible();
    expect(within(dialog).getByText("Portaled mobile body")).toBeVisible();
    await waitFor(() =>
      expect(
        within(dialog).getByRole("tab", { name: "Inspector" }),
      ).toHaveFocus(),
    );

    await user.click(
      within(dialog).getByRole("button", { name: "Mark pending" }),
    );
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(dialog).toBeVisible();

    await user.click(
      within(dialog).getByRole("button", { name: "Clear pending" }),
    );
    await user.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Keyboard entry requests the editor. Closing still returns to the opener.
    const opener = screen.getByRole("button", { name: "Inspect detail" });
    opener.focus();
    await user.keyboard("{Enter}");
    const reopened = screen.getByRole("dialog", { name: "Stage details" });
    expect(reopened).toBeVisible();
    await waitFor(() =>
      expect(
        within(reopened).getByRole("button", { name: "Edit detail" }),
      ).toHaveFocus(),
    );
    await user.click(
      within(reopened).getByRole("button", { name: "Close from stage" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe("status footerSummary hook, Overview Shuffle grid, and header draft controls", () => {
  it("renders Target RTP and Hit rate when footerSummary is provided and omits them when absent", () => {
    const draft = createStudioDraft(96, Number, "base");
    const withSummary: StudioRegistry<number> = {
      ...registry,
      footerSummary: (current) => ({
        targetRtp: `${current.revision.get().value}%`,
        hitRate: "35%",
      }),
    };
    const { container, rerender } = render(
      <StudioShell
        available={[]}
        draft={draft}
        registry={withSummary}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    const foot = container.querySelector<HTMLElement>(
      ".studio-shell-rail-foot",
    )!;
    expect(within(foot).getByText("Target RTP")).toBeVisible();
    expect(within(foot).getByText("96%")).toBeVisible();
    expect(within(foot).getByText("Hit rate")).toBeVisible();
    expect(within(foot).getByText("35%")).toBeVisible();

    act(() => draft.edit("Adjust RTP", () => 95));
    expect(within(foot).getByText("95%")).toBeVisible();

    rerender(
      <StudioShell
        available={[]}
        draft={draft}
        registry={registry}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    expect(screen.queryByText("Target RTP")).toBeNull();
    expect(screen.queryByText("Hit rate")).toBeNull();
  });

  it("shortens rail figures, keeps the full ones readable and shows them in a tooltip", async () => {
    localStorage.clear();
    createMediaController(false);
    const user = userEvent.setup();
    const draft = createStudioDraft(0, Number, "base");
    const { container } = render(
      <StudioShell
        available={["game", "targets", "optimize"]}
        draft={draft}
        registry={{
          ...registry,
          footerSummary: (current) =>
            current.revision.get().value
              ? { targetRtp: "95%", hitRate: "30%" }
              : { targetRtp: "96.25%", hitRate: "34.782609%" },
        }}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    const foot = () =>
      container.querySelector<HTMLElement>(".studio-shell-rail-foot")!;
    const figures = () => foot().querySelector("dl")!;
    const shown = () =>
      [...figures().querySelectorAll("dt, dd")].map((item) =>
        [
          item.querySelector("[aria-hidden]")?.textContent ?? item.textContent,
          item.querySelector(".studio-preview-sr-only")?.textContent,
        ].filter((text) => text !== undefined),
      );
    const tip = () => screen.queryByRole("tooltip")?.textContent;
    const full = "Target RTP 96.25%Hit rate 34.782609%";

    // Open: only the figure that needs more than two decimals is shortened.
    expect(shown()).toEqual([
      ["Target RTP"],
      ["96.25%"],
      ["Hit rate"],
      ["34.78%", "34.782609%"],
    ]);
    expect(figures().querySelector("[tabindex], button")).toBeNull();
    await user.hover(figures());
    expect(tip()).toBe(full);
    await user.unhover(figures());
    expect(tip()).toBeUndefined();

    const toggle = screen.getByRole("button", { name: "Collapse rail" });
    act(() => toggle.focus());
    await user.keyboard("{Shift}");
    act(() => toggle.blur());
    await user.tab();
    while (document.activeElement !== toggle) await user.tab();
    expect(tip()).toBe(full);

    await user.keyboard("{Enter}");
    expect(shown()).toEqual([
      ["RTP", "Target RTP"],
      ["96%", "96.25%"],
      ["Hit", "Hit rate"],
      ["35%", "34.782609%"],
    ]);
    await user.hover(figures());
    expect(tip()).toBe(full);
    await user.unhover(figures());

    // Whole figures need no tooltip when open, but the collapsed rail keeps one.
    act(() => draft.edit("Retarget", () => 1));
    expect(shown()).toEqual([
      ["RTP", "Target RTP"],
      ["95%"],
      ["Hit", "Hit rate"],
      ["30%"],
    ]);
    await user.hover(figures());
    expect(tip()).toBe("Target RTP 95%Hit rate 30%");
    await user.unhover(figures());
    await user.click(screen.getByRole("button", { name: "Expand rail" }));
    expect(shown()).toEqual([["Target RTP"], ["95%"], ["Hit rate"], ["30%"]]);
    await user.hover(figures());
    expect(tip()).toBeUndefined();
    expect(
      screen.getByRole("button", { name: "Targets" }),
    ).not.toHaveAccessibleDescription();
  });

  it("shuffles the Game Overview 5×3 grid deterministically without mutating draft revision, dirty, or undo history", async () => {
    const user = userEvent.setup();
    const initial = decodeLinesDraft(orchardLines);
    const draft = createStudioDraft(initial, decodeLinesDraft, "base");
    render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={studioRegistry}
        source={studioRegistry.sources[1]!}
        modes={studioRegistry.modes(initial)}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    const grid = await screen.findByRole("group", {
      name: "Game overview grid",
    });
    const tilesBefore = within(grid)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(tilesBefore).toHaveLength(15);

    await user.click(screen.getByRole("button", { name: "Shuffle grid" }));
    const tilesAfter = within(grid)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(tilesAfter).toHaveLength(15);
    expect(tilesAfter).not.toEqual(tilesBefore);
    expect(draft.revision.get().id).toBe(0);
    expect(draft.dirty.get()).toBe(false);
    expect(draft.history.get().position).toBe(0);
    expect(screen.getByRole("button", { name: "Undo" })).toBeDisabled();

    // Selecting a tile opens the matching symbol in the Inspector.
    const firstTile = within(grid).getAllByRole("button")[0]!;
    const symbolName = firstTile.getAttribute("aria-label")!.split(",")[0]!;
    await user.click(firstTile);
    expect(
      within(
        screen.getByRole("complementary", { name: "Inspector" }),
      ).getByRole("heading", { name: symbolName }),
    ).toBeVisible();

    // Independent draw source also draws 15 deterministic tiles and shuffles ephemerally.
    act(() =>
      draft.edit("Switch to independent", (current) => ({
        ...current,
        source: "independent",
      })),
    );
    const revBefore = draft.revision.get().id;
    const indepBefore = within(grid)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(indepBefore).toHaveLength(15);
    await user.click(screen.getByRole("button", { name: "Shuffle grid" }));
    const indepAfter = within(grid)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(indepAfter).toHaveLength(15);
    expect(indepAfter).not.toEqual(indepBefore);
    expect(draft.revision.get().id).toBe(revBefore);
  });

  it("keeps Undo, Redo, Game menu/More sheet, and background conflict reporting functional across desktop and phone", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    const draft = createStudioDraft(1, Number, "base");

    function MockSavedHistory({ conflict }: { conflict: boolean }) {
      useReportDraftConflict(
        conflict,
        conflict ? "A newer draft was saved elsewhere." : "",
      );
      return <button type="button">Save draft</button>;
    }

    const { rerender } = render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
        savedHistory={<MockSavedHistory conflict={false} />}
        saved
      />,
    );

    act(() => draft.edit("Rename symbol", () => 2));
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Redo" })).toBeDisabled();

    // Desktop: open Game menu popover and inspect history & Save draft.
    const draftTrigger = screen.getByRole("button", { name: "Status test" });
    await user.click(draftTrigger);
    const dialog = screen.getByRole("dialog", { name: "Game menu" });
    expect(dialog).toBeVisible();
    expect(
      within(dialog).getByRole("button", { name: "Save draft" }),
    ).toBeVisible();
    expect(
      within(dialog).getByRole("list", { name: "Draft revisions" }).textContent,
    ).toContain("Rename symbol");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(draftTrigger).toHaveFocus();

    // Background conflict while Game menu is closed surfaces an alert notice.
    rerender(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
        savedHistory={<MockSavedHistory conflict />}
        saved
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A newer draft was saved elsewhere.",
    );

    // Phone layout moves Undo/Redo into the modal More bottom sheet.
    media.setPhone(true);
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More" }));
    const sheet = screen.getByRole("dialog", { name: "Status test" });
    expect(sheet).toBeVisible();
    expect(screen.getByRole("main", { hidden: true })).toHaveAttribute("inert");
    await user.click(within(sheet).getByRole("button", { name: "Undo" }));
    expect(draft.revision.get().value).toBe(1);
    await user.click(within(sheet).getByRole("button", { name: "Redo" }));
    expect(draft.revision.get().value).toBe(2);
    await user.click(within(sheet).getByRole("button", { name: "Close menu" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("scopes data-stage strictly to the active stage without leaking after visiting Generate", () => {
    createMediaController(false);
    const draft = createStudioDraft(1, Number, "base");
    const stageRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["game", "targets", "generate", "analyze"]),
      editors: {
        game: { requires: ["game"], View: () => <p>Game view</p> },
        targets: { requires: ["targets"], View: () => <p>Targets view</p> },
        generate: {
          requires: ["generate"],
          View: () => <div className="generation-workspace">Generate view</div>,
        },
        analyze: { requires: ["analyze"], View: () => <p>Analyze view</p> },
      },
    };
    const { container, rerender } = render(
      <StudioShell
        available={["game", "targets", "generate", "analyze"]}
        draft={draft}
        registry={stageRegistry}
        source={source}
        modes={[]}
        stage="generate"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );
    const main = container.querySelector("main.studio-preview");
    const work = container.querySelector(".studio-preview-work");
    expect(main).toHaveAttribute("data-stage", "generate");
    expect(work).toHaveAttribute("data-stage", "generate");

    for (const nextStage of ["game", "targets", "analyze"] as const) {
      rerender(
        <StudioShell
          available={["game", "targets", "generate", "analyze"]}
          draft={draft}
          registry={stageRegistry}
          source={source}
          modes={[]}
          stage={nextStage}
          visible
          onStage={() => undefined}
          exitButton={null}
        />,
      );
      expect(main).toHaveAttribute("data-stage", nextStage);
      expect(work).toHaveAttribute("data-stage", nextStage);
      // Hidden visited Generate stage stays mounted inside Activity without affecting data-stage.
      expect(container.querySelector(".generation-workspace")).not.toBeNull();
    }
  });

  it("shows the copyright notice and Built with Upshot badge in the Welcome footer", () => {
    const { container } = render(
      <StudioHost registry={studioRegistry} viewer="footer-test" />,
    );

    const footer = container.querySelector<HTMLElement>(
      "footer.studio-preview-start-footer",
    );
    if (!footer) throw new Error("expected Welcome footer");
    const scope = within(footer);
    const author = scope.getByRole("link", { name: "Dylan Heyes" });
    expect(author).toHaveAttribute("href", "https://www.octadecimal.com");
    expect(author).toHaveAttribute("target", "_blank");
    expect(author).toHaveAttribute("rel", "noopener noreferrer");

    const license = scope.getByRole("link", {
      name: "Noncommercial License",
    });
    expect(license).toHaveAttribute(
      "href",
      "https://github.com/octadecimal/slotbench/blob/main/LICENSE",
    );
    expect(license).toHaveAttribute("target", "_blank");
    expect(license).toHaveAttribute("rel", "noopener noreferrer");

    const badge = scope.getByRole("link", {
      name: /Built with\s*Upshot\s*upshot-plugin\.com/u,
    });
    expect(badge).toHaveAttribute("href", "https://www.upshot-plugin.com");
    expect(badge).toHaveAttribute("target", "_blank");
    expect(badge).toHaveAttribute("rel", "noopener noreferrer");
    expect(footer).toHaveTextContent("© 2027 Dylan Heyes");
  });

  it("defaults to full-width layout, toggles centered width from Game menu, syncs with Preferences, and persists preference", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        media: query,
        matches: query === wideToggleMediaQuery,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => true,
      }),
    });
    const { container, unmount } = render(shell(true));
    const main = container.querySelector("main.studio-preview");
    expect(main).toHaveAttribute("data-wide", "true");
    expect(window.localStorage.getItem(STUDIO_PREFERENCES_STORAGE_KEY)).toBe(
      null,
    );

    await user.click(screen.getByRole("button", { name: "Status test" }));
    const toggle = screen.getByRole("button", {
      name: /Layout:\s*full width/u,
    });
    expect(toggle).toHaveAttribute("aria-pressed", "true");

    await user.click(toggle);
    expect(main).not.toHaveAttribute("data-wide");
    expect(
      screen.getByRole("button", { name: /Layout:\s*centered/u }),
    ).toHaveAttribute("aria-pressed", "false");
    const persistedCentered = JSON.parse(
      window.localStorage.getItem(STUDIO_PREFERENCES_STORAGE_KEY) ?? "{}",
    ) as { layoutWidth?: string };
    expect(persistedCentered.layoutWidth).toBe("centered");

    // Bidirectional sync: Preferences menu reflects Centered and switches back to Full width.
    await user.click(screen.getByRole("button", { name: "Preferences" }));
    const prefsDialog = screen.getByRole("dialog", {
      name: "Studio preferences",
    });
    const layoutGroup = within(prefsDialog).getByRole("radiogroup", {
      name: "Desktop layout width",
    });
    expect(
      within(layoutGroup).getByRole("radio", { name: "Centered" }),
    ).toHaveAttribute("aria-checked", "true");
    await user.click(
      within(layoutGroup).getByRole("radio", { name: "Full width" }),
    );
    expect(main).toHaveAttribute("data-wide", "true");
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("button", { name: "Status test" }));
    await user.click(
      screen.getByRole("button", { name: /Layout:\s*full width/u }),
    );
    expect(main).not.toHaveAttribute("data-wide");

    unmount();
    const second = render(shell(true));
    const secondMain = second.container.querySelector("main.studio-preview");
    expect(secondMain).not.toHaveAttribute("data-wide");
    await user.click(screen.getByRole("button", { name: "Status test" }));
    const secondToggle = screen.getByRole("button", {
      name: /Layout:\s*centered/u,
    });
    expect(secondToggle).toHaveAttribute("aria-pressed", "false");

    await user.click(secondToggle);
    expect(secondMain).toHaveAttribute("data-wide", "true");
    const persistedWide = JSON.parse(
      window.localStorage.getItem(STUDIO_PREFERENCES_STORAGE_KEY) ?? "{}",
    ) as { layoutWidth?: string };
    expect(persistedWide.layoutWidth).toBe("wide");
  });

  it("opens Preferences from the shared menu during Playtest and marks main inert when phone Preferences sheet is open", async () => {
    const user = userEvent.setup();
    const media = createMediaController(false);
    const playtestRegistry: StudioRegistry<number> = {
      ...registry,
      capabilities: new Set(["game"]),
      editors: {
        game: { requires: ["game"], View: () => <p>Game view</p> },
      },
      playtest: () => <p>Playtest body</p>,
    };

    render(
      <StudioShell
        available={["game"]}
        draft={createStudioDraft(1, Number, "base")}
        registry={playtestRegistry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
      />,
    );

    await user.click(
      within(screen.getByRole("banner")).getByRole("button", {
        name: "Playtest",
      }),
    );
    expect(screen.getByText("Playtest body")).toBeVisible();
    await user.click(
      within(screen.getByRole("banner")).getByRole("button", {
        name: source.name,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Preferences" }));
    expect(
      screen.getByRole("dialog", { name: "Studio preferences" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    // Switch to phone: opening Preferences bottom sheet from More marks <main> inert and restores focus on close.
    media.setPhone(true);
    const more = screen.getByRole("button", { name: "More" });
    await user.click(more);
    await user.click(screen.getByRole("button", { name: "Preferences" }));
    expect(
      screen.getByRole("dialog", { name: "Studio preferences" }),
    ).toBeVisible();
    expect(screen.getByRole("main", { hidden: true })).toHaveAttribute("inert");
    await user.click(screen.getByRole("button", { name: "Close preferences" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("main")).not.toHaveAttribute("inert");
    expect(more).toHaveFocus();
  });

  it("does not write preferences to localStorage in tour sandbox mode even when co-mounted with a hidden personal shell", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        media: query,
        matches: query === wideToggleMediaQuery,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => true,
      }),
    });
    const personalDraft = createStudioDraft(1, Number, "base");
    const tourDraft = createStudioDraft(1, Number, "base");

    const { rerender } = render(
      <>
        <div hidden inert>
          <StudioShell
            available={[]}
            draft={personalDraft}
            registry={registry}
            source={source}
            modes={[]}
            stage={undefined}
            visible={false}
            onStage={() => undefined}
            exitButton={null}
            sandbox={false}
          />
        </div>
        <div data-tour-sandbox="true">
          <StudioShell
            available={[]}
            draft={tourDraft}
            registry={registry}
            source={source}
            modes={[]}
            stage={undefined}
            visible
            onStage={() => undefined}
            exitButton={null}
            sandbox
          />
        </div>
      </>,
    );

    const sandboxRoot = document.querySelector<HTMLElement>(
      '[data-tour-sandbox="true"]',
    );
    expect(sandboxRoot).not.toBeNull();
    await user.click(
      within(sandboxRoot!).getByRole("button", { name: "Status test" }),
    );
    const toggle = screen.getByRole("button", {
      name: /Layout:\s*full width/u,
    });
    await user.click(toggle);
    expect(
      screen.getByRole("button", { name: /Layout:\s*centered/u }),
    ).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Preferences" }));
    const prefsDialog = screen.getByRole("dialog", {
      name: "Studio preferences",
    });
    expect(
      within(prefsDialog).getByText("Tour sandbox · session only"),
    ).toBeVisible();
    await user.click(
      within(prefsDialog).getByRole("switch", { name: "Master sound" }),
    );
    expect(window.localStorage.getItem(STUDIO_PREFERENCES_STORAGE_KEY)).toBe(
      null,
    );
    await user.keyboard("{Escape}");

    // Closing the sandbox shell restores the persisted wide layout without touching localStorage.
    rerender(
      <StudioShell
        available={[]}
        draft={personalDraft}
        registry={registry}
        source={source}
        modes={[]}
        stage={undefined}
        visible
        onStage={() => undefined}
        exitButton={null}
        sandbox={false}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Status test" }));
    expect(
      screen.getByRole("button", { name: /Layout:\s*full width/u }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(window.localStorage.getItem(STUDIO_PREFERENCES_STORAGE_KEY)).toBe(
      null,
    );
  });

  it("hides the full-width layout toggle below the 1260px desktop threshold", async () => {
    const user = userEvent.setup();
    let wideMatches = false;
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        media: query,
        get matches() {
          return query === wideToggleMediaQuery ? wideMatches : false;
        },
        onchange: null,
        addEventListener: (
          type: string,
          listener: (event: MediaQueryListEvent) => void,
        ) => {
          if (type === "change" && query === wideToggleMediaQuery) {
            listeners.add(listener);
          }
        },
        removeEventListener: (
          type: string,
          listener: (event: MediaQueryListEvent) => void,
        ) => {
          if (type === "change") listeners.delete(listener);
        },
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => true,
      }),
    });

    render(shell(true));
    await user.click(screen.getByRole("button", { name: "Status test" }));
    expect(screen.queryByRole("button", { name: /^Layout:/u })).toBeNull();

    wideMatches = true;
    act(() => {
      for (const listener of listeners) {
        listener({
          matches: true,
          media: wideToggleMediaQuery,
        } as MediaQueryListEvent);
      }
    });
    expect(
      screen.getByRole("button", { name: /Layout:\s*full width/u }),
    ).toBeVisible();
  });

  it("keeps the desktop draft menu open when opening and closing a ConfirmDialog from inside it", async () => {
    createMediaController(false);
    const user = userEvent.setup();
    const draft = createStudioDraft(1, Number, "base");

    function SavedHistoryWithConfirm() {
      const [confirmOpen, setConfirmOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setConfirmOpen(true)}>
            Delete draft
          </button>
          <ConfirmDialog
            open={confirmOpen}
            title="Delete draft?"
            description="This cannot be undone."
            confirmLabel="Delete"
            onCancel={() => setConfirmOpen(false)}
            onConfirm={() => setConfirmOpen(false)}
          />
        </>
      );
    }

    render(
      <StudioShell
        available={["game"]}
        draft={draft}
        registry={registry}
        source={source}
        modes={[]}
        stage="game"
        visible
        onStage={() => undefined}
        exitButton={null}
        savedHistory={<SavedHistoryWithConfirm />}
        saved
      />,
    );

    await user.click(screen.getByRole("button", { name: "Status test" }));
    const draftMenu = screen.getByRole("dialog", { name: "Game menu" });
    expect(draftMenu).toBeVisible();

    await user.click(
      within(draftMenu).getByRole("button", { name: "Delete draft" }),
    );
    expect(
      screen.getByRole("alertdialog", { name: "Delete draft?" }),
    ).toBeVisible();
    // Game menu remains mounted and open beneath the confirm dialog.
    expect(document.getElementById("studio-game-menu")).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Game menu" })).toBeVisible();
  });
});
