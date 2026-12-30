export const defaultPreloadTimeoutMs = 5_000;

/**
 * Runs an optional preload step that must never keep a game from starting.
 * Throws, rejections, or exceeding `timeoutMs` warn once and return `undefined`
 * so the game opens and prepares that part on first use.
 */
export async function runPreloadStep<T>(
  label: string,
  step: () => T | Promise<T>,
  options?: {
    readonly timeoutMs?: number | undefined;
    readonly warn?: (message: string) => void;
  },
): Promise<T | undefined> {
  const timeoutMs = options?.timeoutMs ?? defaultPreloadTimeoutMs;
  const warn = options?.warn ?? ((message: string) => console.warn(message));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = step();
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
        warn(
          `${label}: timed out after ${timeoutMs} ms; continuing without preloading it.`,
        );
        finish(undefined);
      }, timeoutMs);
      Promise.resolve(result).then(
        (value) => finish(value),
        (error: unknown) => {
          warn(
            `${label}: ${error instanceof Error ? error.message : String(error)}`,
          );
          finish(undefined);
        },
      );
    });
  } catch (error) {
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
