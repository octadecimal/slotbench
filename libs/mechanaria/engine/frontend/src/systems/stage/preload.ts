export const defaultPreloadTimeoutMs = 5_000;

export interface PreloadSignal {
  readonly cancelled: boolean;
}

/**
 * Runs an optional preload step that must never keep a game from starting.
 * Throws, rejections, or exceeding `timeoutMs` warn once and return `undefined`
 * so the game opens and prepares that part on first use. If an async step finishes
 * after timing out, `signal.cancelled` is `true` and `onLate` cleans up any result.
 */
export async function runPreloadStep<T>(
  label: string,
  step: (signal: PreloadSignal) => T | Promise<T>,
  options?: {
    readonly timeoutMs?: number | undefined;
    readonly warn?: (message: string) => void;
    readonly onLate?: (value: T) => void;
  },
): Promise<T | undefined> {
  const timeoutMs = options?.timeoutMs ?? defaultPreloadTimeoutMs;
  const warn = options?.warn ?? ((message: string) => console.warn(message));
  const onLate = options?.onLate;
  const signal = { cancelled: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = step(signal);
    if (
      typeof result !== "object" ||
      result === null ||
      !("then" in result) ||
      typeof (result as PromiseLike<T>).then !== "function"
    ) {
      return result;
    }
    return await new Promise<T | undefined>((resolve) => {
      let settled = false;
      const finish = (value: T | undefined) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve(value);
      };
      timer = setTimeout(() => {
        signal.cancelled = true;
        warn(
          `${label}: timed out after ${timeoutMs} ms; continuing without preloading it.`,
        );
        finish(undefined);
      }, timeoutMs);
      Promise.resolve(result).then(
        (value) => {
          if (settled) {
            if (onLate) {
              try {
                onLate(value);
              } catch (error) {
                warn(
                  `${label} late cleanup: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            }
            return;
          }
          finish(value);
        },
        (error: unknown) => {
          if (settled) return;
          warn(
            `${label}: ${error instanceof Error ? error.message : String(error)}`,
          );
          finish(undefined);
        },
      );
    });
  } catch (error) {
    signal.cancelled = true;
    if (timer !== undefined) clearTimeout(timer);
    warn(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/**
 * Runs a synchronous optional preload step so a failure warns once and falls back
 * to preparing that part on first use instead of preventing startup or restore.
 */
export function runSyncPreloadStep<T>(
  label: string,
  step: () => T,
  warn: (message: string) => void = (message) => console.warn(message),
): T | undefined {
  try {
    return step();
  } catch (error) {
    warn(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/**
 * Loads an optional motion module and creates its controller under the preload timeout.
 * If the module arrives after the timeout or after the stage has stopped, `create` is
 * skipped (and any late instance is immediately destroyed) so nothing leaks.
 */
export async function preloadOptionalResource<
  M,
  R extends { readonly destroy: () => void },
>(options: {
  readonly label: string;
  readonly load: () => Promise<M>;
  readonly create: (mod: M) => R;
  readonly isStopped: () => boolean;
  readonly timeoutMs?: number | undefined;
  readonly warn?: (message: string) => void;
}): Promise<R | undefined> {
  const { label, load, create, isStopped, timeoutMs, warn } = options;
  if (isStopped()) return undefined;
  const resource = await runPreloadStep(
    label,
    async (signal) => {
      const mod = await load();
      if (signal.cancelled || isStopped()) return undefined;
      return create(mod);
    },
    {
      timeoutMs,
      ...(warn && { warn }),
      onLate(late) {
        late?.destroy();
      },
    },
  );
  if (resource && isStopped()) {
    resource.destroy();
    return undefined;
  }
  return resource;
}
