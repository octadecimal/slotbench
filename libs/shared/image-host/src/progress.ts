import WebSocket from "ws";
import { z } from "zod";
import type { ImageHostProgress, ReportImageHostProgress } from "./types.js";

const StepsSchema = z
  .strictObject({
    step: z.int().nonnegative(),
    total: z.int().positive(),
  })
  .refine(({ step, total }) => step <= total);

const TickSchema = z.object({
  type: z.literal("progress"),
  data: z.object({
    prompt_id: z.uuid(),
    node: z.string(),
    value: z.int(),
    max: z.int(),
  }),
});

export interface SamplerObserver {
  acknowledge(promptId: string): void;
  close(): void;
}

export function observeSampler(
  origin: URL,
  clientId: string,
  node: string,
  signal: AbortSignal,
  report: ReportImageHostProgress,
): SamplerObserver | undefined {
  const url = new URL("/ws", origin);
  url.protocol = origin.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("clientId", clientId);
  let socket: WebSocket;
  try {
    socket = new WebSocket(url, {
      followRedirects: false,
      handshakeTimeout: 5000,
      maxPayload: 8 * 1024 * 1024,
      perMessageDeflate: false,
    });
  } catch {
    return undefined;
  }
  let prompt: string | undefined;
  let early: { prompt: string; steps: ImageHostProgress } | undefined;
  let reported = false;
  let stopped = false;

  // A failed handshake or lost socket is only a loss of optional telemetry.
  socket.on("error", () => {});
  socket.once("close", () => {
    const clear = !stopped && !signal.aborted && reported;
    stopped = true;
    early = undefined;
    signal.removeEventListener("abort", close);
    if (clear) report(null);
  });

  function publish(steps: ImageHostProgress) {
    reported = true;
    report(steps);
  }

  socket.on("message", (data, binary) => {
    if (
      stopped ||
      signal.aborted ||
      binary ||
      !Buffer.isBuffer(data) ||
      data.length > 8192
    ) {
      return;
    }
    let message: unknown;
    try {
      message = JSON.parse(data.toString("utf8"));
    } catch {
      return;
    }
    const event = TickSchema.safeParse(message);
    if (!event.success || event.data.data.node !== node) return;
    const { prompt_id, value, max } = event.data.data;
    const steps = StepsSchema.safeParse({ step: value, total: max });
    if (!steps.success) return;
    if (prompt === undefined) early = { prompt: prompt_id, steps: steps.data };
    else if (prompt === prompt_id) publish(steps.data);
  });

  function close() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener("abort", close);
    // The peer need not answer a closing frame for the worker to exit.
    socket.terminate();
  }

  signal.addEventListener("abort", close, { once: true });
  return {
    acknowledge(id: string) {
      prompt = id;
      if (!stopped && !signal.aborted && early?.prompt === id) {
        publish(early.steps);
      }
      early = undefined;
    },
    close,
  };
}
