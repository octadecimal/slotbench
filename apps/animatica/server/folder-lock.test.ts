import { fork } from "node:child_process";
import { once } from "node:events";
import { realpath } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import { acquireFolderLock } from "./folder-lock.ts";
import { temporaryFolder } from "./studio.test-support.ts";

const lockWorkerMessage = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("acquired") }),
  z.strictObject({ type: z.literal("busy") }),
]);

describe("Finding 1 (review 2): OS-held cross-process lock", () => {
  it("prevents two real processes from holding the lock at the same time and releases instantly on SIGKILL", async () => {
    const folder = await realpath(await temporaryFolder());
    const worker = join(
      import.meta.dirname,
      "folder-lock-worker.test-support.ts",
    );

    // 1. Holder acquires the OS lock.
    const holder = fork(worker, [folder, "hold"]);
    onTestFinished(() => {
      holder.kill("SIGKILL");
    });
    const holderMsg: unknown = await once(holder, "message");
    const [holderStatus] = z
      .tuple([lockWorkerMessage], z.unknown())
      .parse(holderMsg);
    expect(holderStatus.type).toBe("acquired");

    // 2. While holder is alive, a second real process cannot acquire it (0ms wait -> busy).
    const contender = fork(worker, [folder, "try"]);
    onTestFinished(() => {
      contender.kill("SIGKILL");
    });
    const contenderMsg: unknown = await once(contender, "message");
    const [contenderStatus] = z
      .tuple([lockWorkerMessage], z.unknown())
      .parse(contenderMsg);
    expect(contenderStatus.type).toBe("busy");
    await once(contender, "exit");

    // 3. Kill holder with SIGKILL, then race two real processes immediately — EXACTLY ONE acquires!
    const holderExit = once(holder, "exit");
    holder.kill("SIGKILL");
    await holderExit;

    const racerA = fork(worker, [folder, "hold"]);
    const racerB = fork(worker, [folder, "hold"]);
    onTestFinished(() => {
      racerA.kill("SIGKILL");
      racerB.kill("SIGKILL");
    });
    const rawMsgs: readonly unknown[] = await Promise.all([
      once(racerA, "message"),
      once(racerB, "message"),
    ]);
    const [resA] = z.tuple([lockWorkerMessage], z.unknown()).parse(rawMsgs[0]);
    const [resB] = z.tuple([lockWorkerMessage], z.unknown()).parse(rawMsgs[1]);
    const acquiredCount = [resA, resB].filter(
      (r) => r.type === "acquired",
    ).length;
    expect(acquiredCount).toBe(1);

    // 4. Kill both racers and verify this process immediately acquires and releases cleanly.
    const exits = Promise.all([once(racerA, "exit"), once(racerB, "exit")]);
    racerA.kill("SIGKILL");
    racerB.kill("SIGKILL");
    await exits;

    const mine = await acquireFolderLock(folder, 500);
    expect(mine.ok).toBe(true);
    if (!mine.ok) return;

    // 5. Optional: an incoming connection to the lock endpoint is closed at once and does not delay release().
    const probe = connect(mine.handle.lockAddress);
    const closed = once(probe, "close");
    await closed;
    const releaseStart = Date.now();
    await mine.handle.release();
    expect(Date.now() - releaseStart).toBeLessThan(1000);

    // 6. Optional: a held lock listener is unref'd and does not keep a process alive on its own.
    const unrefChild = fork(worker, [folder, "hold-unref"]);
    onTestFinished(() => {
      unrefChild.kill("SIGKILL");
    });
    const unrefExit = once(unrefChild, "exit");
    const unrefMsg: unknown = await once(unrefChild, "message");
    const [unrefStatus] = z
      .tuple([lockWorkerMessage], z.unknown())
      .parse(unrefMsg);
    expect(unrefStatus.type).toBe("acquired");
    // Disconnect IPC so only the unref'd lock server remains; process must exit cleanly on its own!
    unrefChild.disconnect();
    const [exitCode] = z
      .tuple([z.number().nullable(), z.unknown()])
      .parse(await unrefExit);
    expect(exitCode).toBe(0);
  });
});
