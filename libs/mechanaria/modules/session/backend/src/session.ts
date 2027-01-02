import { createHash } from "node:crypto";
import {
  createRunning,
  mustPass,
  type ModuleContext,
  type ModuleDescriptor,
  type Running,
} from "mechanaria-engine-core/contract";
import { random } from "mechanaria-engine-core/systems/backend/random";
import {
  onePerStorage,
  recordedSessionSchema,
  recordsOf,
  storage,
} from "mechanaria-engine-core/systems/backend/storage";
import {
  checkSession,
  moneySchema,
  sessionSchema,
} from "mechanaria-engine-core/wire";
import { z } from "zod";

const module = "session";

const recordSchema = z.strictObject({
  module: z.literal(module),
  version: z.literal(1),
  session: recordedSessionSchema,
  /** All of the session's money is in it, whatever the setting says later. */
  currency: sessionSchema.shape.currency,
  startBalance: moneySchema,
});

/** The currency of every session that was started, by its fingerprint. */
const currenciesOf = onePerStorage((storage) => {
  const currencies = new Map<string, string>();
  for (const { line, record } of recordsOf(storage, module, recordSchema)) {
    if (currencies.has(record.session)) {
      throw new Error(`Record ${line} starts a session for the second time.`);
    }
    currencies.set(record.session, record.currency);
  }
  return currencies;
});

/**
 * The only place that turns a session's id into the name that records and other modules
 * know it by. The id is as good as a password, so nothing else needs to see it.
 */
const fingerprint = (id: string) =>
  `sha256:${createHash("sha256").update(id).digest("hex")}`;

/** Runs the session module. It never waits, so a snap has nothing to cut short. */
export function createSession(
  context: ModuleContext,
  descriptor: ModuleDescriptor,
): Running {
  const { settings } = context;
  const ids = context.system(random);
  const records = context.system(storage);
  const currencies = currenciesOf(records);

  const describe = (more: Readonly<Record<string, unknown>>) =>
    checkSession({
      currency: settings["currency"],
      language: settings["language"],
      rules: {
        betLevels: String(settings["betLevels"]).trim().split(/\s+/),
        minimumSpinMs: settings["minimumSpinMs"],
        autoplay: settings["autoplay"],
        quickStop: settings["quickStop"],
        turbo: settings["turbo"],
      },
      ...more,
    });
  // A wrong setting shows here, and not when the first player comes.
  const { rules } = mustPass(
    "What the settings make of a session",
    describe({ sessionId: ids.id(), balance: settings["startBalance"] }),
  );
  const startBalance = String(settings["startBalance"]);

  const known = (id: unknown) => {
    if (typeof id !== "string") return undefined;
    const session = fingerprint(id);
    return currencies.has(session) ? session : undefined;
  };

  return createRunning(descriptor, () => ({
    triggers: {
      async start({ id }) {
        if (id !== undefined) {
          const session = known(id);
          return session
            ? { outcome: "resumed", id, session }
            : { outcome: "unknown" };
        }
        const made = ids.id();
        const session = fingerprint(made);
        const currency = String(settings["currency"]);
        await records.append({
          module,
          version: 1,
          session,
          currency,
          startBalance,
        });
        currencies.set(session, currency);
        return {
          outcome: "new",
          id: made,
          session,
          credit: `${session}-start`,
          startBalance,
        };
      },
      find({ id }) {
        const session = known(id);
        return session ? { known: true, session } : { known: false };
      },
      checkBet: ({ bet }) => ({
        allowed: rules.betLevels.some((level) => level === bet),
      }),
      describe({ id, balance, lastRound }) {
        const session = known(id);
        const currency = session && currencies.get(session);
        if (!currency) throw new Error("There is no such session.");
        const { lastRound: last, ...rest } = mustPass(
          "The session message",
          describe({
            sessionId: id,
            balance,
            currency,
            ...(lastRound !== undefined && { lastRound }),
          }),
        );
        return { answer: { ...rest, ...(last && { lastRound: last }) } };
      },
    },
    reads: { rules: () => rules },
  }));
}
