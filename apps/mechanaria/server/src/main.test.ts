import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { checkBooks } from "./check-books.ts";
import { newSession, recordsIn, send } from "./server.test-support.ts";

// Starting a process takes seconds on a busy machine, and each test starts two.
const limit = { timeout: 60_000 };

const folder = mkdtempSync(join(tmpdir(), "mechanaria-main-"));
const processes = new Set<ChildProcess>();
afterAll(async () => {
  await Promise.all([...processes].map(kill));
  rmSync(folder, { recursive: true });
});

/** Ends it as a crash does: nothing is closed, and it hears of nothing. */
async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "close");
  child.kill("SIGKILL");
  await closed;
}

function run(...given: string[]) {
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "main.ts"), ...given],
    { stdio: ["ignore", "pipe", "pipe"], cwd: folder },
  );
  processes.add(child);
  let said = "";
  const closed = once(child, "close");
  const waiting = new Set<() => void>();
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (text) => {
      said += String(text);
      for (const look of waiting) look();
    });
  }
  /** Resolves with what a pattern finds in the output, now or later. */
  const says = (pattern: RegExp) =>
    new Promise<string>((resolve, reject) => {
      const look = () => {
        const found = pattern.exec(said);
        if (!found) return;
        waiting.delete(look);
        resolve(found[1] ?? found[0]);
      };
      waiting.add(look);
      look();
      void closed.then(() => reject(new Error(`It ended, and said: ${said}`)));
    });
  return { child, says, closed, said: () => said };
}

describe.concurrent("a process that is killed", () => {
  it.each(["opened", "debited", "picked", "credited"])(
    "after a round is %s finishes it at the next start",
    limit,
    async (step) => {
      const data = join(folder, step);
      const options = ["--data", data, "--port", "0"];
      const first = run(...options, "--pause-after", step);
      const url = await first.says(/Listening on (\S+)/);
      const sessionId = await newSession(url);
      const message = { sessionId, requestId: "request-1", bet: "500" };
      const answer = send(url, "spin", message).catch(() => "cut off");
      await first.says(/Paused after/);
      await kill(first.child);
      expect(await answer).toBe("cut off");

      const second = run(...options);
      const next = await second.says(/Listening on (\S+)/);
      expect(second.said()).toContain(`It had stopped after "${step}".`);
      const { body } = await send(next, "spin", message);
      expect(body["outcome"]).toBe("settled");
      const records = recordsIn(join(data, "journal.ndjson"));
      expect([...checkBooks(records).balances.values()]).toEqual([
        body["balance"],
      ]);
      expect(records.filter(({ step }) => step === "picked")).toHaveLength(1);
      await kill(second.child);
    },
  );
});

it.each([
  [[], "Name the folder for the journal"],
  [["--data", "x", "--port", "many"], "The port is a number"],
  [["--data", "x", "--pause-after", "lunch"], "--pause-after is one of"],
])("says how it is used, given %j", limit, async (given, reason) => {
  const { closed, said } = run(...given);
  const [code] = (await closed) as [number];
  expect([code, said()]).toEqual([
    1,
    expect.stringContaining(reason) as string,
  ]);
});

it(
  "opens a game relative to the command and refuses two bad files before making a journal",
  limit,
  async () => {
    const source = new URL(
      "../../../../libs/mechanaria/games/pocket-lines/",
      import.meta.url,
    );
    const title = "Spaced ü game";
    const copy = join(folder, title);
    mkdirSync(copy);
    for (const part of ["game.json", "scene", "assets", "math"]) {
      cpSync(new URL(part, source), join(copy, part), { recursive: true });
    }
    const launch = run(
      "--game",
      title,
      "--data",
      "other-journal",
      "--port",
      "0",
    );
    const url = await launch.says(/Listening on (\S+)/);
    expect(await newSession(url)).toMatch(/^[A-Za-z0-9_-]{22,128}$/);
    await kill(launch.child);
    writeFileSync(join(copy, "game.json"), "{");
    rmSync(join(copy, "assets/images/table.png"));
    const broken = run("--game", title, "--data", "bad-journal", "--port", "0");
    const [code] = (await broken.closed) as [number];
    expect(code).toBe(1);
    expect(broken.said()).toMatch(
      /game\.json:[\s\S]*assets\/images\/table\.png:/,
    );
    expect(existsSync(join(folder, "bad-journal"))).toBe(false);
  },
);
