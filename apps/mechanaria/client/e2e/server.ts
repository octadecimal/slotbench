import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base } from "@playwright/test";

const program = fileURLToPath(
  new URL("../../server/src/played.test-support.ts", import.meta.url),
);

/** A round that is closed, as the journal has it. */
export interface Closed {
  readonly as: string;
  readonly bet: string;
  /** What the round paid, in millionths of the bet. Zero when it has no round. */
  readonly total: string;
  readonly balance: string;
}

interface RoundRecord {
  readonly module: string;
  readonly round: string;
  readonly step: string;
  readonly bet?: string;
  readonly as?: string;
  readonly balance?: string;
  readonly recorded?: { readonly total: string };
}

/** The real server, in a process of its own on the port that the page asks. */
export function createServer() {
  const folders: string[] = [];
  const newFolder = () => {
    const folder = mkdtempSync(join(tmpdir(), "mechanaria-e2e-"));
    folders.push(folder);
    return folder;
  };
  let data = newFolder();
  let running: ReturnType<typeof spawn> | undefined;
  let said = "";
  const waiting = new Set<() => void>();

  const says = (text: string) =>
    new Promise<void>((resolve, reject) => {
      const look = () => {
        if (said.includes(text)) resolve();
        else if (!running) reject(new Error(`It ended, and said: ${said}`));
        else return;
        waiting.delete(look);
      };
      waiting.add(look);
      look();
    });
  const records = () =>
    readFileSync(join(data, "journal.ndjson"), "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => JSON.parse(line) as RoundRecord);
  const rounds = () =>
    records().filter(({ module }) => module === "round-store");

  /** Ends it as a crash does. It hears of nothing. */
  const kill = async () => {
    if (!running) return;
    const closed = once(running, "close");
    running.kill("SIGKILL");
    await closed;
  };
  return {
    /** Starts it on the folder of the last one. The options are those of the program. */
    async start(options: Readonly<Record<string, string>> = {}) {
      said = "";
      const child = spawn(process.execPath, [
        program,
        ...[
          "--data",
          data,
          "--port",
          process.env.MECHANARIA_SERVER_E2E_PORT ?? "",
        ],
        ...Object.entries(options).flatMap(([name, value]) => [
          `--${name}`,
          value,
        ]),
      ]);
      running = child;
      for (const stream of [child.stdout, child.stderr]) {
        stream.on("data", (text) => {
          said += String(text);
          for (const look of waiting) look();
        });
      }
      child.on("close", () => {
        running = undefined;
        for (const look of waiting) look();
      });
      await says("Listening on");
    },
    says,
    kill,
    /** The next start is on a folder that knows nobody. */
    forget: () => (data = newFolder()),
    /** How many rounds were opened, closed or not. */
    opened: () => rounds().filter(({ step }) => step === "opened").length,
    entries: () => records().map(({ module }) => module),
    /** The journal of a replay, without the ids assigned to this request. */
    replay: () =>
      rounds().map(({ step, bet, as, balance, recorded }) => ({
        step,
        bet,
        as,
        balance,
        recorded,
      })),
    /** Every closed round, in the order in which they closed. */
    closed: (): Closed[] => {
      const all = rounds();
      const of = (round: string, step: string) =>
        all.find((one) => one.round === round && one.step === step);
      return all
        .filter(({ step }) => step === "closed")
        .map(({ round, as = "", balance = "" }) => ({
          as,
          balance,
          bet: of(round, "opened")?.bet ?? "",
          total: of(round, "picked")?.recorded?.total ?? "0",
        }));
    },
    async end() {
      await kill();
      for (const folder of folders) rmSync(folder, { recursive: true });
    },
  };
}

/** Playwright test with an isolated server fixture per test. */
export const test = base.extend<{ server: ReturnType<typeof createServer> }>({
  // Playwright wants the first one to be taken apart.
  // eslint-disable-next-line no-empty-pattern
  server: async ({}, use) => {
    const server = createServer();
    await use(server);
    await server.end();
  },
});
