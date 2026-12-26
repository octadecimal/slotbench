import { act, cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { openStandIn, standInGame } from "mechanaria-studio-editing/stand-in";
import { afterEach, describe, expect, it } from "vitest";
import { PlayRound } from "./play-round.tsx";

afterEach(cleanup);

const asked = (calls: readonly { readonly asked: string }[]) =>
  calls.map((call) => call.asked);

describe("Play round", () => {
  it("plays and pauses a game without errors", async () => {
    const { studio, preview } = await openStandIn();
    render(<PlayRound studio={studio} />);
    await userEvent.click(screen.getByRole("button", { name: "Play round" }));
    act(() => preview.set({ playing: true }));
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(asked(preview.calls)).toEqual(["play", "pause"]);
  });

  it("is off with errors, is still reached by the keyboard, and says why", async () => {
    const { started } = standInGame.frontend.orchestrations;
    const { studio, preview } = await openStandIn({
      document: {
        ...standInGame,
        frontend: { ...standInGame.frontend, orchestrations: { started } },
      },
    });
    render(<PlayRound studio={studio} />);
    const play = screen.getByRole("button", {
      name: "Play round",
      description: /Play is off while the game has errors/,
    });
    await userEvent.tab();
    expect(document.activeElement).toBe(play);
    expect(play.getAttribute("aria-disabled")).toBe("true");
    await userEvent.keyboard("{Enter}");
    expect(preview.calls).toEqual([]);
    // A round that plays when an error appears stops.
    act(() => preview.set({ playing: true }));
    expect(asked(preview.calls)).toEqual(["pause"]);
  });

  it("says why while there is no picture to play", async () => {
    const { studio, preview } = await openStandIn();
    preview.set({ picture: "none" });
    render(<PlayRound studio={studio} />);
    const play = screen.getByRole("button", {
      name: "Play round",
      description: "There is no picture to play yet.",
    });
    expect(play.getAttribute("aria-disabled")).toBe("true");
  });
});
