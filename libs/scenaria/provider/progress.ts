import WebSocket from 'ws';
import { z } from 'zod';
import { OperationSteps, type ReportOperationSteps } from '../contracts/index.ts';

const tick = z.object({
  type: z.literal('progress'),
  data: z.object({ prompt_id: z.uuid(), node: z.string(), value: z.int(), max: z.int() }),
});

export function observeSampler(origin: URL, client: string, node: string, signal: AbortSignal,
  report: ReportOperationSteps) {
  const url = new URL('/ws', origin);
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('clientId', client);
  let socket: WebSocket;
  try {
    socket = new WebSocket(url, {
      followRedirects: false, handshakeTimeout: 5000, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false,
    });
  } catch {
    return;
  }
  let prompt: string | undefined;
  let early: { prompt: string; steps: OperationSteps } | undefined;
  let reported = false;
  let stopped = false;
  // A failed handshake or lost socket is only a loss of optional telemetry.
  socket.on('error', () => {});
  socket.once('close', () => {
    const clear = !stopped && !signal.aborted && reported;
    stopped = true;
    early = undefined;
    signal.removeEventListener('abort', close);
    if (clear) report(null);
  });
  function publish(steps: OperationSteps) {
    reported = true;
    report(steps);
  }
  socket.on('message', (data, binary) => {
    if (stopped || signal.aborted || binary || !Buffer.isBuffer(data) || data.length > 8192) return;
    let message: unknown;
    try { message = JSON.parse(data.toString('utf8')); } catch { return; }
    const event = tick.safeParse(message);
    if (!event.success || event.data.data.node !== node) return;
    const { prompt_id, value, max } = event.data.data;
    const steps = OperationSteps.safeParse({ step: value, total: max });
    if (!steps.success) return;
    if (prompt === undefined) early = { prompt: prompt_id, steps: steps.data };
    else if (prompt === prompt_id) publish(steps.data);
  });
  function close() {
    if (stopped) return;
    stopped = true;
    signal.removeEventListener('abort', close);
    // The peer need not answer a closing frame for the worker to exit.
    socket.terminate();
  }
  signal.addEventListener('abort', close, { once: true });
  return {
    acknowledge(id: string) {
      prompt = id;
      if (!stopped && !signal.aborted && early?.prompt === id) publish(early.steps);
      early = undefined;
    },
    close,
  };
}
