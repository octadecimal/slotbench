import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  openStandIn,
  standInGame,
  standInRound,
  type StandIn,
} from "mechanaria-studio-editing/stand-in";
import { afterEach, describe, expect, it } from "vitest";
import { RoundView } from "./index.ts";

afterEach(cleanup);

const [started, completed] = standInRound.answer.round.events;
if (!started || !completed) throw new Error("The sample has two events.");
const award = (sequence: number) => ({
  ...started,
  sequence,
  payload: {
    kind: "award-applied",
    id: `${sequence}`,
    requested: "0",
  } as const,
});
/** Its two awards are claimed, so the player is at step 0, 3 or 4. */
const claimedRound = {
  ...standInRound,
  id: "claimed",
  title: "Claimed awards",
  answer: {
    ...standInRound.answer,
    round: {
      ...standInRound.answer.round,
      events: [started, award(1), award(2), { ...completed, sequence: 3 }],
    },
  },
};

const claiming = {
  ...standInGame,
  frontend: {
    ...standInGame.frontend,
    orchestrations: {
      ...standInGame.frontend.orchestrations,
      pay: {
        title: "Show wins",
        on: { round: "round-started", claims: ["award-applied"] },
        do: [{ block: "wait-for-time", ms: 1 }],
      },
    },
  },
};

async function open(
  options: Parameters<typeof openStandIn>[0] = {},
): Promise<StandIn> {
  const standIn = await openStandIn({ document: claiming, ...options });
  standIn.preview.set({ round: claimedRound.id, steps: 4 });
  const studio = {
    ...standIn.studio,
    rounds: [claimedRound, standInRound],
  };
  render(<RoundView studio={studio} />);
  return standIn;
}

const jumps = ({ preview }: StandIn) =>
  preview.calls.flatMap((call) => (call.asked === "jumpTo" ? [call.step] : []));
const at = ({ preview }: StandIn, step: number) =>
  act(() => preview.set({ step }));
const frame = () =>
  act(() => new Promise((done) => requestAnimationFrame(() => done(null))));
const scrubber = () =>
  screen.getByRole<HTMLInputElement>("slider", {
    name: "Scrub through the recorded round",
  });
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const list = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "Recorded round" });

describe("the round view", () => {
  it("has a start mark and a mark for each event, with the mode of each", async () => {
    const standIn = await open();
    const marks = screen
      .getByRole("group", { name: "Events of the round" })
      .querySelectorAll("button");
    expect([...marks].map((mark) => mark.getAttribute("aria-label"))).toEqual([
      "Step 0, start",
      "Step 1, begin: round started, Base game",
      "Step 2, award: award applied, Base game",
      "Step 3, award: award applied, Base game",
      "Step 4, end: round completed, Base game",
    ]);
    await userEvent.click(button(/^Step 3,/));
    expect(jumps(standIn)).toEqual([3]);
  });

  it("follows the preview, not what was asked for", async () => {
    const standIn = await open();
    await userEvent.click(button(/^Step 2,/));
    // A step that the preview ignores leaves the scrubber where the preview is.
    expect(scrubber().value).toBe("0");
    expect(button("Step 0, start").getAttribute("aria-current")).toBe("step");
    at(standIn, 3);
    expect(scrubber().value).toBe("3");
    expect(button(/^Step 3,/).getAttribute("aria-current")).toBe("step");
    expect(scrubber().getAttribute("aria-valuetext")).toBe(
      "Step 3 of 4, Base game, award applied",
    );
  });

  it("moves by button over the claimed events", async () => {
    const standIn = await open();
    at(standIn, 3);
    await userEvent.click(button("Previous event"));
    at(standIn, 0);
    at(standIn, 3);
    await userEvent.click(button("Next event"));
    expect(jumps(standIn)).toEqual([0, 4]);
    at(standIn, 4);
    at(standIn, 0);
    expect(button("Previous event").getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(button("Previous event"));
    expect(jumps(standIn)).toHaveLength(2);
    await userEvent.click(button("Next event"));
    expect(jumps(standIn)).toEqual([0, 4, 3]);
  });

  it.each([
    ["ArrowLeft", 0],
    ["ArrowDown", 0],
    ["PageDown", 0],
    ["ArrowRight", 4],
    ["ArrowUp", 4],
    ["PageUp", 4],
    ["Home", 0],
    ["End", 4],
  ])("moves by %s over the claimed events", async (key, step) => {
    const standIn = await open();
    at(standIn, 3);
    fireEvent.keyDown(scrubber(), { key });
    expect(jumps(standIn)).toEqual([step]);
  });

  it("leaves a combination with a modifier to the browser", async () => {
    const standIn = await open();
    at(standIn, 3);
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      const options = { key: "ArrowLeft", [modifier]: true };
      expect(fireEvent.keyDown(scrubber(), options), modifier).toBe(true);
      expect(fireEvent.keyDown(button(/^Step 3,/), options), modifier).toBe(
        true,
      );
    }
    expect(jumps(standIn)).toEqual([]);
  });

  it("has only the current mark in the tab order, and moves from it by key", async () => {
    const standIn = await open();
    at(standIn, 3);
    const marks = [
      ...screen
        .getByRole("group", { name: "Events of the round" })
        .querySelectorAll("button"),
    ];
    expect(marks.map((mark) => mark.tabIndex)).toEqual([-1, -1, -1, 0, -1]);
    button(/^Step 3,/).focus();
    for (const [key, from, to] of [
      ["ArrowLeft", 3, 0],
      ["ArrowRight", 0, 3],
      ["PageUp", 3, 4],
      ["Home", 4, 0],
      ["End", 0, 4],
    ] as const) {
      at(standIn, from);
      fireEvent.keyDown(document.activeElement ?? document.body, { key });
      expect(document.activeElement, key).toBe(marks[to]);
      expect(jumps(standIn).at(-1), key).toBe(to);
    }
  });

  it("asks once a frame for the newest step of a drag", async () => {
    const standIn = await open();
    for (const value of ["1", "2", "3", "4"]) {
      fireEvent.change(scrubber(), { target: { value } });
    }
    expect(jumps(standIn)).toEqual([]);
    expect(scrubber().value).toBe("4");
    await frame();
    expect(jumps(standIn)).toEqual([4]);
    // The preview ignored it, so the scrubber is where the preview is.
    expect(scrubber().value).toBe("0");
  });

  it("shows where a claim lands once the preview is there", async () => {
    const standIn = await open();
    at(standIn, 3);
    fireEvent.change(scrubber(), { target: { value: "1" } });
    await frame();
    expect(scrubber().value).toBe("3");
  });

  it("does not let a pending drag stop a round that starts to play", async () => {
    const standIn = await open();
    fireEvent.change(scrubber(), { target: { value: "4" } });
    act(() => standIn.preview.set({ playing: true }));
    await frame();
    expect(jumps(standIn)).toEqual([]);
    expect(scrubber().value).toBe("0");
    // A drag while it plays is meant, and moves it.
    fireEvent.change(scrubber(), { target: { value: "4" } });
    await frame();
    expect(jumps(standIn)).toEqual([4]);
  });

  it.each([
    [0, ["ArrowLeft", "ArrowDown", "PageDown", "Home"]],
    [4, ["ArrowRight", "ArrowUp", "PageUp", "End"]],
  ])(
    "does nothing at step %i for the keys that lead further",
    async (end, keys) => {
      const standIn = await open();
      at(standIn, end);
      act(() => standIn.preview.set({ playing: true }));
      const mark = button(new RegExp(`^Step ${end},`));
      for (const key of keys) {
        // Not passed on, so that the page does not scroll.
        expect(fireEvent.keyDown(scrubber(), { key }), key).toBe(false);
        expect(fireEvent.keyDown(mark, { key }), key).toBe(false);
      }
      expect(jumps(standIn)).toEqual([]);
    },
  );

  it("gives up a drag that another move overtakes", async () => {
    const standIn = await open();
    fireEvent.change(scrubber(), { target: { value: "4" } });
    fireEvent.click(button(/^Step 1,/));
    await frame();
    expect(jumps(standIn)).toEqual([1]);
  });

  it("does not let a frame reach another round", async () => {
    const standIn = await open();
    fireEvent.change(scrubber(), { target: { value: "4" } });
    act(() => standIn.preview.set({ round: standInRound.id }));
    await frame();
    expect(jumps(standIn)).toEqual([]);

    fireEvent.change(scrubber(), { target: { value: "2" } });
    fireEvent.change(list(), { target: { value: claimedRound.id } });
    await frame();
    expect(jumps(standIn)).toEqual([]);
  });

  it("announces a step that a button asked for, and not one of a drag or key", async () => {
    const standIn = await open();
    const status = () => screen.getByRole("status").textContent;
    await userEvent.click(button("Next event"));
    at(standIn, 3);
    expect(status()).toBe("Step 3 of 4, Base game, award applied");
    fireEvent.keyDown(scrubber(), { key: "End" });
    at(standIn, 4);
    expect(status()).toBe("");
    fireEvent.change(scrubber(), { target: { value: "0" } });
    await frame();
    at(standIn, 0);
    expect(status()).toBe("");
    expect(
      document.querySelectorAll("[aria-live], [role=status]"),
    ).toHaveLength(1);
  });

  it("stays quiet while a round plays, and says when it is over", async () => {
    const standIn = await open();
    const status = () => screen.getByRole("status").textContent;
    await userEvent.click(button("Next event"));
    at(standIn, 3);
    act(() => standIn.preview.set({ playing: true, lifecycle: "presenting" }));
    expect(status()).toBe("");
    act(() =>
      standIn.preview.set({ playing: false, step: 4, lifecycle: "idle" }),
    );
    expect(status()).toBe("The round is over.");
  });

  it("says what a step recorded, and who claims or answers it", async () => {
    const standIn = await open();
    const step = () => screen.getByText(/^Step \d of 4$/).parentElement;
    expect(step()?.textContent).toContain("Nothing has been shown yet.");
    at(standIn, 1);
    expect(step()?.textContent).toContain("round started");
    expect(step()?.textContent).toContain("runs");
    await userEvent.click(button("Show wins"));
    expect(standIn.studio.selection.read().opened?.kind).toBe("orchestration");
    at(standIn, 3);
    expect(step()?.textContent).toContain("claimed by");
  });

  it("shows an orchestration that no view can show without a button", async () => {
    const standIn = await open({ canOpen: () => false });
    at(standIn, 1);
    expect(screen.queryByRole("button", { name: "Show wins" })).toBeNull();
    expect(screen.getByText("Show wins")).toBeTruthy();
  });

  it("shows settled beside shown, with a missing value as missing", async () => {
    const standIn = await open();
    act(() =>
      standIn.preview.set({
        values: {
          win: { settled: "300", shown: "100" },
          bet: { settled: "100", shown: null },
        },
      }),
    );
    const cells = (row: string) =>
      [
        ...(screen.getByRole("rowheader", { name: row }).parentElement
          ?.children ?? []),
      ]
        .slice(1)
        .map((cell) => cell.textContent);
    expect(cells("Settled")).toEqual(["$3.00", "$1.00"]);
    expect(cells("Shown")).toEqual(["$1.00, behind settled", "—missing"]);
    expect(screen.queryByText(/The round is over/)).toBeNull();
  });

  it("says that the round is over once every shown value equals the settled one", async () => {
    const standIn = await open();
    act(() =>
      standIn.preview.set({
        step: 4,
        lifecycle: "idle",
        values: { win: { settled: "300", shown: "300" } },
      }),
    );
    expect(screen.getByText(/The round is over/)).toBeTruthy();
  });

  it("does not say that all is shown while a shown value is missing", async () => {
    const standIn = await open();
    act(() =>
      standIn.preview.set({
        step: 4,
        lifecycle: "idle",
        values: { win: { settled: "300", shown: null } },
      }),
    );
    expect(screen.queryByText(/every shown value equals/)).toBeNull();
  });

  it("lists the picked round while it is built, then the preview's again", async () => {
    const standIn = await open();
    act(() => standIn.preview.set({ picture: "current" }));
    standIn.preview.showRound = (round) => {
      standIn.preview.set({ picture: "building" });
      expect(round.id).toBe(standInRound.id);
    };
    await userEvent.selectOptions(list(), standInRound.id);
    expect(list().value).toBe(standInRound.id);
    // It could not be built, so the preview still has the round before.
    act(() => standIn.preview.set({ picture: "old" }));
    expect(list().value).toBe(claimedRound.id);
    // A build for something else does not bring the pick back.
    act(() => standIn.preview.set({ picture: "building" }));
    expect(list().value).toBe(claimedRound.id);
  });

  it("says that play is blocked while the game has errors", async () => {
    const standIn = await openStandIn({
      document: {
        ...claiming,
        frontend: {
          ...claiming.frontend,
          orchestrations: { pay: claiming.frontend.orchestrations.pay },
        },
      },
    });
    standIn.preview.set({ round: standInRound.id });
    render(<RoundView studio={standIn.studio} />);
    expect(screen.getByText(/Play is blocked by \d+ error/)).toBeTruthy();
  });
});
