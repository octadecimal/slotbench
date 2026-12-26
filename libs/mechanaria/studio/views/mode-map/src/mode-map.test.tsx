import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  openStandIn,
  standInGame,
  standInMath,
  type StandInOptions,
} from "mechanaria-studio-editing/stand-in";
import { afterEach, describe, expect, it } from "vitest";
import { ModeMapLabel, ModeMapView } from "./index.ts";

afterEach(cleanup);

const runs = [{ block: "wait-for-time", ms: 1 }];

const answered = {
  ...standInGame,
  frontend: {
    ...standInGame.frontend,
    orchestrations: {
      ...standInGame.frontend.orchestrations,
      clear: {
        title: "Clear the marks",
        on: { round: "round-started" },
        phase: "before",
        do: runs,
      },
      begin: {
        title: "Begin",
        on: { round: "round-started" },
        do: runs,
      },
      tidy: {
        title: "Tidy up",
        on: { round: "round-started" },
        phase: "after",
        do: runs,
      },
      pay: {
        title: "Pay at the start",
        on: { round: "round-started", claims: ["award-applied"] },
        phase: "before",
        do: runs,
      },
      key: {
        title: "Spin with Space",
        on: { target: "input", event: "spinPressed" },
        do: [
          {
            block: "call",
            target: "network",
            trigger: "requestRound",
            with: { bet: { from: "shown.bet" } },
          },
        ],
      },
      gone: {
        title: "Hold while disconnected",
        on: { target: "network", event: "disconnected" },
        do: runs,
      },
    },
  },
};

const unanswered = {
  ...standInGame,
  frontend: { ...standInGame.frontend, orchestrations: {} },
};

async function open(options: StandInOptions = { document: answered }) {
  const stand = await openStandIn(options);
  render(
    <>
      <ModeMapLabel studio={stand.studio} />
      <ModeMapView studio={stand.studio} />
    </>,
  );
  return stand;
}

/** The stand-in studio with other math, to have what its own does not. */
async function withMath(change: Partial<typeof standInMath>) {
  const { studio } = await openStandIn({ document: answered });
  const state = studio.document.read();
  const changed = {
    ...state,
    reading: { ...state.reading, math: { ...standInMath, ...change } },
  };
  return {
    ...studio,
    document: { ...studio.document, read: () => changed },
  };
}

const row = (mode: string, name: string) => {
  const rows = within(screen.getByRole("region", { name: mode })).getAllByRole(
    "listitem",
  );
  const found = rows.find((one) =>
    one.querySelector(".mode-map-event")?.textContent?.startsWith(name),
  );
  if (!found) throw new Error(`No row ${name}.`);
  return found;
};

const current = () =>
  [...document.querySelectorAll("[aria-current]")].map(
    (one) =>
      one.getAttribute("aria-label") ??
      one.querySelector("h2, h3, .mode-map-event")?.textContent,
  );

describe("the mode map", () => {
  it("shows the four states, the mode and what answers each event", async () => {
    await open();
    const states = within(
      screen.getByRole("list", { name: "Lifecycle" }),
    ).getAllByRole("heading");
    expect(states.map((one) => one.textContent)).toEqual([
      "Loading",
      "Idle",
      "Waiting for the round",
      "Presenting",
    ]);
    const started = row("Base game", "round started");
    expect(started.textContent).toContain("before");
    expect(
      within(started)
        .getAllByRole("button")
        .map((one) => one.textContent),
    ).toEqual(["Clear the marks", "Pay at the start", "Begin", "Tidy up"]);
    expect(row("Base game", "round completed").textContent).toContain(
      "Answered with nothing",
    );
    expect(screen.getByRole("heading", { name: "At any time" })).toBeDefined();
    expect(screen.getByText("network.disconnected")).toBeDefined();
    expect(screen.queryByText(/no answer/i)).toBeNull();
  });

  it("shows a missing answer as an error, also on the tab", async () => {
    await open({ document: unanswered });
    expect(row("Base game", "round started").textContent).toContain(
      "No orchestration",
    );
    expect(row("Base game", "round started").textContent).toContain(
      "The game cannot run until something answers it.",
    );
    expect(screen.getByText("(an event has no orchestration)")).toBeDefined();
  });

  it("opens an orchestration by key and marks the one that is open", async () => {
    const user = userEvent.setup();
    const { studio } = await open();
    const button = screen.getByRole("button", { name: "Begin" });
    button.focus();
    await user.keyboard("{Enter}");
    expect(studio.selection.read().opened).toEqual({
      kind: "orchestration",
      at: "frontend/orchestrations/begin",
    });
    expect(button.getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(button);
  });

  it("is plain text where no view can open an orchestration", async () => {
    await open({ document: answered, canOpen: () => false });
    expect(screen.queryByRole("button")).toBeNull();
    expect(row("Base game", "round started").textContent).toContain("Begin");
  });

  it("marks the state, the mode and the event from the preview's step", async () => {
    const { preview } = await open();
    expect(current()).toEqual(["Idle"]);
    act(() => preview.set({ lifecycle: "presenting", step: 0 }));
    expect(current()).toEqual(["Presenting"]);
    act(() => preview.set({ lifecycle: "presenting", step: 1 }));
    expect(current()).toEqual(["Presenting", "Base game", "round started"]);
    act(() => preview.set({ lifecycle: "idle", step: 2 }));
    expect(current()).toEqual(["Idle"]);
  });

  it("changes with the game", async () => {
    const { studio, storage } = await open();
    expect(screen.queryByText("No orchestration")).toBeNull();
    storage.file = unanswered;
    await act(() => studio.document.reload());
    expect(screen.getAllByText("No orchestration")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Begin" })).toBeNull();
  });

  it("marks no state when the first build of the preview failed", async () => {
    const { preview } = await open();
    act(() =>
      preview.set({ picture: "none", lifecycle: "loading", failure: "No." }),
    );
    expect(current()).toEqual([]);
    act(() => preview.set({ picture: "building", lifecycle: "loading" }));
    expect(current()).toEqual(["Loading"]);
  });

  it("says in words where the line under the states goes", async () => {
    await open();
    expect(document.querySelector(".mode-map-back")?.textContent).toBe(
      "From Presenting back to Idle: round complete, shown equals settled",
    );
  });

  it("shows a claimed event and all three phases", async () => {
    const studio = await withMath({
      events: ["round-started", "award-applied"],
    });
    render(<ModeMapView studio={studio} />);
    const started = row("Base game", "round started");
    expect(
      [...started.querySelectorAll(".mode-map-answer")].map(
        (one) => one.textContent,
      ),
    ).toEqual([
      "beforeClear the marks",
      "beforePay at the start",
      "mainBegin",
      "afterTidy up",
    ]);
    expect(row("Base game", "award applied").textContent).toContain(
      "claimed byPay at the start",
    );
  });

  it("says in the second mode what it shares with the first", async () => {
    const studio = await withMath({ modes: ["base", "free-spins"] });
    render(<ModeMapView studio={studio} />);
    expect(row("Base game", "round started").textContent).not.toContain(
      "shared",
    );
    expect(row("Free spins", "round started").textContent).toContain(
      "shared. The same orchestrations answer this event in Base game",
    );
  });

  it("puts what asks for a round in Idle", async () => {
    await open();
    const idle = screen.getByRole("heading", { name: "Idle" }).closest("li");
    expect(idle?.textContent).toContain("input.spinPressed");
    expect(idle?.textContent).toContain("Spin with Space");
    expect(idle?.textContent).not.toContain("Hold while disconnected");
  });
});
