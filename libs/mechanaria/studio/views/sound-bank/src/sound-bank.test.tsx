import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openStandIn, standInGame } from "mechanaria-studio-editing/stand-in";
import { openBank } from "./sound-bank.test-support.ts";
import { opensSoundBank, SoundBank, SoundBankLabel } from "./index.ts";

const scrolled = vi.fn<(element: Element) => void>();

beforeEach(() => {
  scrolled.mockClear();
  // The stand-in for the browser scrolls nothing.
  Element.prototype.scrollIntoView = function () {
    scrolled(this);
  };
});
afterEach(cleanup);

const row = (title: string) =>
  screen.getByRole("row", { name: new RegExp(`^${title}`) });

it("opens for a sound only", () => {
  expect(opensSoundBank({ kind: "sound", sound: "ping" })).toBe(true);
  expect(opensSoundBank({ kind: "game" })).toBe(false);
});

it("counts the sounds in its tab", async () => {
  const { studio } = await openBank();
  render(
    <button type="button">
      <SoundBankLabel studio={studio} />
    </button>,
  );
  expect(screen.getByRole("button")).toHaveAccessibleName(
    "Sound bank, 4 sounds",
  );
});

it("says each sound's name, kind, length, uses and placeholder", async () => {
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent)).toEqual(
    ["Sound", "Kind", "Length", "Used by", "Listen"],
  );
  const ping = within(row("Ping")).getAllByRole("cell");
  expect(ping.map((cell) => cell.textContent)).toEqual([
    "Pingplaceholder",
    "Effect, loops",
    "0:01",
    "Module: Lamp · Sound, Orchestration: Round started, Scene: main · while on stage+2and 2 more: Orchestration: Round started, Scene: main · while on stage",
    "",
  ]);
});

it("counts the further uses for where there is no room for them", async () => {
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  expect(
    within(row("Ping")).getByText("+2").closest("[title]"),
  ).toHaveAttribute(
    "title",
    "Orchestration: Round started, Scene: main · while on stage",
  );
  expect(within(row("Tick")).queryByText(/^\+/)).toBeNull();
});

it("says that a sound is used by nobody", async () => {
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  expect(within(row("Table music")).getByText("Not used")).toBeVisible();
});

it("says that a sound has no file, and gives it no play button", async () => {
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  const music = row("Table music");
  expect(within(music).getAllByRole("cell")[4]).toHaveTextContent(
    "No file, so it cannot be played",
  );
  expect(within(music).queryByRole("button", { name: /Play/ })).toBeNull();
  expect(within(music).getAllByRole("cell")[2]).toHaveTextContent(/^$/);
});

it("writes a length of under a second with its tenth, and minutes", async () => {
  const { studio } = await openBank();
  const lengths: Record<string, number> = {
    ping: 92.4,
    tick: 0.08,
    click: 0.96,
  };
  render(
    <SoundBank
      studio={{
        ...studio,
        sounds: { ...studio.sounds, seconds: (id) => lengths[id] },
      }}
    />,
  );
  const length = (title: string) =>
    within(row(title)).getAllByRole("cell")[2]?.textContent;
  expect(length("Ping")).toBe("1:32");
  expect(length("Tick")).toBe("0:00.1");
  expect(length("Click")).toBe("0:01");
});

it("plays a looping sound until it is stopped", async () => {
  const user = userEvent.setup();
  const { studio, sounds } = await openBank();
  render(<SoundBank studio={studio} />);
  const play = screen.getByRole("button", { name: "Play Ping" });
  await user.click(play);
  expect(sounds.calls).toEqual([{ asked: "play", sound: "ping" }]);
  expect(play).toHaveAccessibleName("Stop Ping");
  expect(play).toHaveFocus();
  await user.click(play);
  expect(sounds.calls.at(-1)).toEqual({ asked: "stop" });
  expect(play).toHaveAccessibleName("Play Ping");
});

it("ends the first sound when a second one plays", async () => {
  const user = userEvent.setup();
  const { studio, sounds } = await openBank();
  render(<SoundBank studio={studio} />);
  await user.click(screen.getByRole("button", { name: "Play Ping" }));
  await user.click(screen.getByRole("button", { name: "Play Tick" }));
  expect(sounds.calls.at(-1)).toEqual({ asked: "play", sound: "tick" });
  expect(screen.getByRole("button", { name: "Play Ping" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop Tick" })).toBeVisible();
});

it("shows Play again when a sound ends by itself", async () => {
  const user = userEvent.setup();
  const { studio, sounds } = await openBank();
  render(<SoundBank studio={studio} />);
  await user.click(screen.getByRole("button", { name: "Play Ping" }));
  act(() => sounds.stop());
  expect(screen.getByRole("button", { name: "Play Ping" })).toBeVisible();
});

it("selects a sound by its row or its name, not by playing it", async () => {
  const user = userEvent.setup();
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  const selected = () => studio.selection.read().selected;
  await user.click(screen.getByRole("button", { name: "Play Ping" }));
  expect(selected()).toEqual({ kind: "game" });
  await user.click(within(row("Tick")).getAllByRole("cell")[1]!);
  expect(selected()).toEqual({ kind: "sound", sound: "tick" });
  const name = screen.getByRole("button", { name: "Ping" });
  name.focus();
  await user.keyboard("{Enter}");
  expect(selected()).toEqual({ kind: "sound", sound: "ping" });
  expect(name).toHaveAttribute("aria-current", "true");
  expect(row("Ping")).toHaveAttribute("data-selected", "true");
  expect(row("Tick")).not.toHaveAttribute("data-selected", "true");
});

it("brings the row of a sound that was opened elsewhere into view", async () => {
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  act(() => studio.selection.open({ kind: "sound", sound: "tick" }));
  expect(scrolled.mock.calls).toEqual([
    [within(row("Tick")).getAllByRole("cell")[0]],
  ]);
});

it("says that an empty bank has no sounds", async () => {
  const { studio } = await openStandIn({
    document: { ...standInGame, sounds: {}, frontend: {} },
  });
  render(<SoundBank studio={studio} />);
  expect(screen.getByText("The bank has no sounds.")).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
});

it("brings the row back when the same sound is opened again", async () => {
  const { studio } = await openBank();
  render(<SoundBank studio={studio} />);
  // As the list of problems does, with one object for every press.
  const tick = { kind: "sound", sound: "tick" } as const;
  act(() => studio.selection.open(tick));
  act(() => studio.selection.open(tick));
  expect(scrolled).toHaveBeenCalledTimes(2);
});
