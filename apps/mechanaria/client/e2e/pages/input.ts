// The demo scene with a spin button and both bet buttons, which only say what they hear.
import { startSystems } from "../../src/start-systems.ts";
import { pocketLines } from "./pocket-lines.ts";

declare global {
  interface Window {
    heard: string[];
    /** Says whether a button can be pressed. */
    setButton: (name: ButtonName, on: boolean) => void;
    /** Moves it from rest, as a module does. */
    moveButton: (name: ButtonName, x: number, y: number) => void;
    stopInput: () => void;
  }
}

// The first is not the one in front: "less" is in front of "more".
const elements = { spin: "spin-button", more: "bet-plus", less: "bet-minus" };
type ButtonName = keyof typeof elements;

const heard: string[] = [];
window.heard = heard;
const { input, stage } = await startSystems(
  document,
  await pocketLines(document),
);
input.running.listen((event) => heard.push(event));
const watch = (name: ButtonName) => {
  const button = input.system.watch(
    { scene: "pocket-table", element: elements[name] },
    {
      held: (is) => heard.push(`${name} ${is ? "down" : "up"}`),
      pressed: () => heard.push(`${name} pressed`),
    },
  );
  button.set({ name, on: true });
  return button;
};
const buttons = {
  spin: watch("spin"),
  more: watch("more"),
  less: watch("less"),
};
window.setButton = (name, on) => buttons[name].set({ name, on });
window.moveButton = (name, x, y) =>
  stage.system
    .element({ scene: "pocket-table", element: elements[name] })
    .move(x, y);
window.stopInput = input.stop;
document.title = "Ready";
