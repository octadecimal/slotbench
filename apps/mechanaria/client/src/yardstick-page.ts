import {
  createYardstick,
  type YardstickResult,
} from "mechanaria-engine-frontend/systems/stage/yardstick";

export interface YardstickPageApi {
  readonly measure: (durationMs: number) => Promise<YardstickResult>;
}

declare global {
  interface Window {
    __mechanariaYardstick?: YardstickPageApi;
  }
}

/** Opens the engine's Part 2 yardstick page when `?yardstick=<layers>` is requested. */
export async function openYardstickPage(page: Document): Promise<void> {
  const win = page.defaultView;
  if (!win) throw new Error("No window for yardstick page.");
  const params = new URLSearchParams(win.location.search);
  const layers = Number(params.get("yardstick") ?? "4");
  const canvas = page.querySelector("canvas");
  if (!canvas) throw new Error("The page has no canvas.");
  page.querySelector("progress")?.remove();

  const yardstick = await createYardstick({
    canvas,
    layers: Number.isFinite(layers) && layers > 0 ? layers : 4,
  });

  win.__mechanariaYardstick = {
    measure: (durationMs) => yardstick.measure(durationMs),
  };
}
