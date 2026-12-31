import {
  computeSizeCosts,
  type SizeCosts,
  type SizeCostsCalculator,
  type SizeCostsInput,
} from "@slotbench/animatica-document";

/** The part of a `Worker` used here. */
export interface CostsWorker {
  postMessage(input: SizeCostsInput): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<SizeCosts>) => void,
  ): void;
  addEventListener(
    type: "error" | "messageerror",
    listener: (event: Event) => void,
  ): void;
  terminate(): void;
}

interface Job {
  readonly input: SizeCostsInput;
  readonly resolve: (costs: SizeCosts | undefined) => void;
  readonly reject: (reason: unknown) => void;
}

const startSizeCostsWorker = (): CostsWorker =>
  new Worker(new URL("./size-costs-worker.ts", import.meta.url), {
    type: "module",
  });

/**
 * Size costs from a worker, started at the first request. One request runs at a time and only the newest one
 * waits behind it. If the worker cannot start or fails, the costs are worked
 * out on this thread, as they were before there was a worker.
 */
export function createSizeCosts(
  startWorker: () => CostsWorker = startSizeCostsWorker,
): SizeCostsCalculator {
  let worker: CostsWorker | undefined;
  let running: Job | undefined;
  let waiting: Job | undefined;
  /** The one request waiting for this thread, when there is no worker. */
  let here: Job | undefined;
  let failed = false;
  let closed = false;

  const computeHere = (job: Job) => {
    const scheduled = here !== undefined;
    here?.resolve(undefined);
    here = job;
    if (scheduled) return;
    setTimeout(() => {
      if (closed || !here) return;
      const { input, resolve, reject } = here;
      here = undefined;
      try {
        const { scene, motion, pictureFiles } = input;
        resolve(computeSizeCosts(scene, motion, pictureFiles));
      } catch (error) {
        reject(error);
      }
    });
  };

  const fail = () => {
    failed = true;
    worker?.terminate();
    const newest = waiting ?? running;
    if (waiting) running?.resolve(undefined);
    running = waiting = undefined;
    if (newest) computeHere(newest);
  };

  const send = (job: Job) => {
    running = job;
    try {
      worker?.postMessage(job.input);
    } catch {
      // The input cannot be copied to the worker. This thread can still read it.
      fail();
    }
  };

  // Not before it is needed: a document that fails to open leaves no worker behind.
  const start = () => {
    try {
      worker = startWorker();
      worker.addEventListener("message", (event) => {
        running?.resolve(event.data);
        running = undefined;
        const next = waiting;
        waiting = undefined;
        if (next) send(next);
      });
      worker.addEventListener("error", (event) => {
        // Handled by working the costs out here, so it is not an uncaught error.
        event.preventDefault();
        fail();
      });
      worker.addEventListener("messageerror", fail);
    } catch {
      // No worker in this browser, or its script is not allowed to start.
      failed = true;
    }
  };

  return {
    calculate(input) {
      return new Promise((resolve, reject) => {
        if (closed) {
          resolve(undefined);
          return;
        }
        const job = { input, resolve, reject };
        if (!worker && !failed) start();
        if (failed) computeHere(job);
        else if (running) {
          waiting?.resolve(undefined);
          waiting = job;
        } else send(job);
      });
    },
    close() {
      closed = true;
      running = waiting = here = undefined;
      worker?.terminate();
    },
  };
}
