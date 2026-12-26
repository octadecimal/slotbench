import "@testing-library/jest-dom/vitest";
import { act, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import {
  groupsGame,
  groupsWorld,
  openStandIn,
  orchestrationsGame,
  orchestrationsWorld,
} from "mechanaria-studio-editing/stand-in";
import { expect, it } from "vitest";
import { Inspector, opensInspector } from "./index.ts";

const everything = "frontend/orchestrations/everything";
const together = `${everything}/do/0/then/0/do/0/do/0`;

type Options = NonNullable<Parameters<typeof openStandIn>[0]>;

async function open({
  document = orchestrationsGame,
  world = orchestrationsWorld,
}: Pick<Options, "document" | "world"> = {}) {
  const { studio } = await openStandIn({ document, world });
  render(<Inspector studio={studio} />);
  const show = (kind: "orchestration" | "block", at: string) =>
    act(() => studio.selection.select({ kind, at }));
  return { studio, show };
}

const heading = (name: string) => screen.getByRole("heading", { name });
const field = (name: string) => screen.getByRole("textbox", { name });

it("describes an orchestration", async () => {
  const { show } = await open();
  expect(opensInspector({ kind: "block", at: everything })).toBe(true);
  show("orchestration", everything);
  expect(heading("Everything at once")).toBeVisible();
  expect(screen.getByText(/Runs on/).closest("p")).toHaveTextContent(
    "Runs on round started in Base game. 11 actions.",
  );
});

it.each([
  ["do/0", "If", { Condition: "shown.count > 0" }, {}],
  ["do/0/then/0", "First of", {}, {}],
  ["do/0/then/0/do/0", "For each", {}, { Each: "win", In: "claimed" }],
  ["do/0/then/0/do/0/do/0", "Together", {}, {}],
  [
    "do/0/then/0/do/0/do/0/do/0",
    "Call a trigger",
    {
      Trigger: "spin(speed, bet, word)",
      With: '2, $2.50, "Line win"',
      Then: "Wait for spun",
    },
    { Target: "drum" },
  ],
  ["do/0/then/0/do/0/do/0/do/1/do/1", "Wait for a time", { Time: "250" }, {}],
  ["do/0/then/0/do/1", "Wait for an event", {}, { Event: "drum.pressed" }],
  ["do/0/else/0", "In order", {}, {}],
  [
    "do/0/else/0/do/0",
    "Set a model value",
    { To: "claimed.count" },
    { Value: "shown.count" },
  ],
  ["do/0/else/0/do/1", "Run an orchestration", {}, {}],
] as const)("shows the block at %s", async (at, title, values, names) => {
  const { show } = await open();
  show("block", `${everything}/${at}`);
  expect(heading(title)).toBeVisible();
  expect(screen.getByText("In “Everything at once”.")).toBeVisible();
  for (const [label, value] of Object.entries(values)) {
    expect(field(label)).toHaveValue(value);
    expect(field(label)).toHaveAttribute("readonly");
  }
  for (const [label, name] of Object.entries(names)) {
    expect(screen.getByRole("group", { name: label })).toHaveTextContent(name);
  }
});

it("counts branches and opens what a run names", async () => {
  const { studio, show } = await open();
  show("block", together);
  expect(screen.getByText(/Runs 2 branches at once/)).toBeVisible();
  show("block", `${everything}/do/0/else/0/do/1`);
  await userEvent.click(
    screen.getByRole("button", { name: "Count once more" }),
  );
  expect(studio.selection.read().selected).toEqual({
    kind: "orchestration",
    at: "frontend/orchestrations/helper",
  });
  expect(heading("Count once more")).toBeVisible();
});

it("says when the selected block is gone", async () => {
  const { show } = await open();
  show("block", `${everything}/do/7`);
  expect(heading("This action is gone")).toBeVisible();
});

const subtitle = () => screen.getByText(/^Runs/).closest("p");

it("describes one that only a run starts, and one that answers with nothing", async () => {
  const { show } = await open();
  show("orchestration", "frontend/orchestrations/helper");
  expect(subtitle()).toHaveTextContent(
    "Runs when another orchestration runs it. 1 action.",
  );
  show("orchestration", "frontend/orchestrations/completed");
  expect(screen.getByText(/No actions/)).toBeVisible();
});

it("names the group, and the mode inside one", async () => {
  const { show } = await open();
  show("orchestration", "frontend/children/show/orchestrations/clearAll");
  expect(subtitle()).toHaveTextContent("Runs on clear(), inside Show.");
});

it("names the mode of a recorded event inside a group too", async () => {
  const { show } = await open({ document: groupsGame, world: groupsWorld });
  show("orchestration", "frontend/children/turner/orchestrations/started");
  expect(subtitle()).toHaveTextContent(
    "Runs on round started in Base game, inside Turner.",
  );
});

it("says when the selected orchestration is gone", async () => {
  const { show } = await open();
  show("orchestration", "frontend/orchestrations/lost");
  expect(heading("This orchestration is gone")).toBeVisible();
});

it("says what a call names that is not there", async () => {
  const stop = { block: "call", trigger: "stop" };
  const { show } = await open({
    document: {
      ...orchestrationsGame,
      frontend: {
        ...orchestrationsGame.frontend,
        orchestrations: {
          one: {
            title: "One",
            do: [
              { ...stop, target: "nowhere" },
              { ...stop, target: "drum", trigger: "jump" },
            ],
          },
        },
      },
    },
  });
  show("block", "frontend/orchestrations/one/do/0");
  expect(screen.getByRole("group", { name: "Target" })).toHaveTextContent(
    "nowhere",
  );
  expect(screen.getByText(/here to call/)).toHaveTextContent(
    "There is no nowhere here to call.",
  );
  expect(screen.queryByRole("textbox", { name: "Then" })).toBeNull();
  show("block", "frontend/orchestrations/one/do/1");
  expect(screen.getByText(/no trigger/)).toHaveTextContent(
    "drum has no trigger of that name.",
  );
});

it("opens the panel of a system that a call is aimed at", async () => {
  const { studio, show } = await open({
    world: {
      ...orchestrationsWorld,
      systems: [
        {
          name: "audio",
          about: "Plays sounds.",
          triggers: { stop: { with: {}, finishes: "stopped" } },
          events: {},
          reads: {},
        },
      ],
    },
    document: {
      ...orchestrationsGame,
      frontend: {
        ...orchestrationsGame.frontend,
        orchestrations: {
          one: {
            title: "One",
            do: [{ block: "call", target: "audio", trigger: "stop" }],
          },
        },
      },
    },
  });
  show("block", "frontend/orchestrations/one/do/0");
  await userEvent.click(screen.getByRole("button", { name: "audio" }));
  expect(studio.selection.read().selected).toEqual({
    kind: "system",
    name: "audio",
  });
  expect(heading("audio")).toBeVisible();
});
