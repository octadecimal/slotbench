import { openRig } from "./drawing.js";

const [bent, cut] = await Promise.all([openRig(false), openRig(true)]);
document.querySelector("#bent")!.append(bent.canvas);
document.querySelector("#cut")!.append(cut.canvas);
const time = document.querySelector<HTMLInputElement>("#time")!;
const elapsed = document.querySelector("#elapsed")!;
function show() {
  const value = time.valueAsNumber;
  elapsed.textContent = `${value} ms`;
  bent.draw(value);
  cut.draw(value);
}
time.addEventListener("input", show);
show();
time.disabled = false;
