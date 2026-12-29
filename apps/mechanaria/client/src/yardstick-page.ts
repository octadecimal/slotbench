import {
  createYardstick,
  type YardstickResult,
} from "mechanaria-engine-frontend/systems/stage";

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
  const rawFit = params.get("fitScale");
  const fitScale = rawFit !== null ? Number(rawFit) : undefined;
  const canvas = page.querySelector("canvas");
  if (!canvas) throw new Error("The page has no canvas.");
  page.querySelector("progress")?.remove();

  const yardstick = await createYardstick({
    canvas,
    layers: Number.isFinite(layers) && layers > 0 ? layers : 4,
    ...(fitScale !== undefined && Number.isFinite(fitScale) && fitScale > 0
      ? { fitScale }
      : {}),
  });

  win.__mechanariaYardstick = {
    measure: (durationMs) => yardstick.measure(durationMs),
  };
}
