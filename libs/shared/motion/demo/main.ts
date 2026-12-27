import { openRig } from "./drawing.js";
import { openBigWin } from "./big-win.js";

const [bent, cut, win] = await Promise.all([
  openRig(false),
  openRig(true),
  openBigWin(Math.min(2, window.devicePixelRatio)),
]);
const player = win.player();
player.play("idle", 0, { target: { kind: "element", id: "kite" } });
player.play("Big win", 140, { position: { column: 0, row: 0 } });
document.querySelector("#bent")!.append(bent.canvas);
document.querySelector("#cut")!.append(cut.canvas);
document.querySelector("#win")!.append(win.app.canvas);
const time = document.querySelector<HTMLInputElement>("#time")!;
const elapsed = document.querySelector("#elapsed")!;
function show() {
  const value = time.valueAsNumber;
  elapsed.textContent = `${value} ms`;
  bent.draw(value);
  cut.draw(value);
  player.draw(value);
  win.app.render();
}
time.addEventListener("input", show);
show();
time.disabled = false;
