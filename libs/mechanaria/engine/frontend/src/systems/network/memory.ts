import { spinRequestSchema } from "mechanaria-engine-core/wire";
import { z } from "zod";

/** The storage of a tab. */
export type Memory = Pick<Storage, "getItem" | "setItem">;

const keptSchema = z.object({
  sessionId: spinRequestSchema.shape.sessionId.optional(),
  /** A spin that has no answer yet. */
  asked: spinRequestSchema.omit({ sessionId: true }).optional(),
});
type Kept = z.infer<typeof keptSchema>;
export type Asked = NonNullable<Kept["asked"]>;

/**
 * What a tab remembers when its page is loaded again. A browser may refuse to keep
 * anything. Then the game goes on, and the next page starts a new session.
 */
export function createMemory(
  storage: () => Memory,
  report: (failure: unknown) => void,
  identity?: string,
) {
  const key = identity === undefined ? "mechanaria" : `mechanaria:${identity}`;
  let kept: Kept | undefined;
  const load = (): Kept => {
    try {
      return keptSchema.parse(JSON.parse(storage().getItem(key) ?? "{}"));
    } catch {
      // It is not ours, or it cannot be read.
      return {};
    }
  };
  return {
    read: () => (kept ??= load()),
    write(next: Kept) {
      kept = next;
      try {
        storage().setItem(key, JSON.stringify(next));
      } catch {
        report(new Error("The browser does not keep the session."));
      }
    },
  };
}
