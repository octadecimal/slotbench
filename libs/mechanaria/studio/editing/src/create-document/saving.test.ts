import { describe, expect, it } from "vitest";
import type { Saved } from "../storage/index.ts";
import { standInGame, type StandIn } from "../stand-in/index.ts";
import { meter, open, row, setting } from "./document.test-support.ts";

const state = ({ studio }: StandIn) => studio.document.read().file;

/** Makes the next saves wait, and gives the way to answer them. */
function held(standIn: StandIn): (answer: Saved) => void {
  const answers: ((answer: Saved) => void)[] = [];
  standIn.storage.save = () =>
    new Promise((resolve) => {
      answers.push(resolve);
    });
  return (answer) => {
    expect(answers).toHaveLength(1);
    answers.pop()?.(answer);
  };
}

const done: Saved = { saved: true, version: "2" };
const done3: Saved = { saved: true, version: "3" };

describe("the saved state", () => {
  it("is saved, then unsaved, saving and saved", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    expect(state(standIn)).toBe("saved");
    document.run(setting(meter, "time", 100));
    expect(state(standIn)).toBe("unsaved");

    const saving = document.save();
    expect(state(standIn)).toBe("saving");
    await saving;

    expect(state(standIn)).toBe("saved");
    expect(standIn.storage.saves).toMatchObject([{ version: "1" }]);
    document.run(setting(meter, "time", 200));
    await document.save();
    expect(standIn.storage.saves[1]?.version).toBe("2");
  });

  it("says saved again when undo returns to what was saved", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    document.run(setting(meter, "time", 100));
    await document.save();

    document.undo();
    expect(state(standIn)).toBe("unsaved");
    document.redo();
    expect(state(standIn)).toBe("saved");
  });

  it("keeps an edit that was made while a save ran unsaved", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const answer = held(standIn);
    document.run(setting(meter, "time", 100));
    const saving = document.save();

    document.run(setting(meter, "time", 200));
    expect(state(standIn)).toBe("saving");
    answer(done);
    await saving;

    expect(state(standIn)).toBe("unsaved");
    document.undo();
    expect(state(standIn)).toBe("saved");
  });

  it("runs one save at a time", async () => {
    const standIn = await open();
    const answer = held(standIn);

    const first = standIn.studio.document.save();
    const second = standIn.studio.document.save();
    await Promise.resolve();
    answer(done);
    await Promise.all([first, second]);

    expect(state(standIn)).toBe("saved");
  });

  it.each([
    ["changed-on-disk", "changed-on-disk"],
    ["refused", "failed"],
  ] as const)(
    "keeps the document and undo when a save answers %s",
    async (why, file) => {
      const standIn = await open();
      const { document } = standIn.studio;
      document.run(setting(meter, "time", 100));
      standIn.storage.answer = { saved: false, why, message: "Not saved." };

      await document.save();

      expect(document.read()).toMatchObject({
        file,
        message: "Not saved.",
        canUndo: true,
      });
      expect(row(standIn.studio, "Meter", "time")?.value).toBe(100);
    },
  );

  it("says why when the storage cannot be reached", async () => {
    const standIn = await open();
    standIn.studio.document.run(setting(meter, "time", 100));
    standIn.storage.save = () => Promise.reject(new Error("No server."));

    await standIn.studio.document.save();

    expect(standIn.studio.document.read()).toMatchObject({
      file: "failed",
      message: "No server.",
    });
  });

  it("says saved when a save fails with nothing to save", async () => {
    const standIn = await open();
    standIn.storage.save = () => Promise.reject(new Error("No server."));

    await standIn.studio.document.save();

    expect(state(standIn)).toBe("saved");
  });

  it("forgets a failed save once nothing is left to save", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    document.run(setting(meter, "time", 100));
    standIn.storage.answer = { saved: false, why: "refused", message: "No." };
    await document.save();

    document.undo();

    expect(state(standIn)).toBe("saved");
    expect(document.read()).not.toHaveProperty("message");
  });

  it("still says that the file changed on disk after an undo", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    document.run(setting(meter, "time", 100));
    standIn.storage.answer = {
      saved: false,
      why: "changed-on-disk",
      message: "Someone else.",
    };
    await document.save();

    document.undo();

    expect(state(standIn)).toBe("changed-on-disk");
  });
});

describe("saving while a save runs", () => {
  function heldSaves(standIn: StandIn) {
    const calls: {
      readonly version: string;
      readonly document: unknown;
      readonly resolve: (answer: Saved) => void;
      readonly reject: (error: Error) => void;
    }[] = [];
    standIn.storage.save = (document, version) =>
      new Promise((resolve, reject) => {
        calls.push({ version, document, resolve, reject });
      });
    return calls;
  }

  it("saves once more with the latest state and returned version", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const calls = heldSaves(standIn);
    const seenFiles: string[] = [];
    document.subscribe(() => {
      seenFiles.push(document.read().file);
    });

    document.run(setting(meter, "time", 100));
    const first = document.save();
    document.run(setting(meter, "time", 200));
    const second = document.save();
    document.run(setting(meter, "time", 300));

    expect(calls).toHaveLength(1);
    let secondSettled = false;
    void second.then(() => {
      secondSettled = true;
    });

    calls[0]?.resolve(done);
    await first;

    expect(secondSettled).toBe(false);
    expect(state(standIn)).toBe("saving");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.version).toBe("2");

    calls[1]?.resolve(done3);
    await second;

    expect(state(standIn)).toBe("saved");
    expect(row(standIn.studio, "Meter", "time")?.value).toBe(300);
    expect(
      seenFiles
        .slice(seenFiles.indexOf("saving"))
        .every((f) => f === "saving" || f === "saved"),
    ).toBe(true);
  });

  it("runs only one follow-up when save is pressed several times", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const calls = heldSaves(standIn);

    document.run(setting(meter, "time", 100));
    const first = document.save();
    document.run(setting(meter, "time", 200));
    const second = document.save();
    const third = document.save();

    calls[0]?.resolve(done);
    await first;
    expect(calls).toHaveLength(2);

    calls[1]?.resolve(done3);
    await Promise.all([second, third]);
    expect(calls).toHaveLength(2);
    expect(state(standIn)).toBe("saved");
  });

  it("remembers another follow-up when save is pressed during the follow-up", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const calls = heldSaves(standIn);

    document.run(setting(meter, "time", 100));
    const first = document.save();
    document.run(setting(meter, "time", 200));
    const second = document.save();

    calls[0]?.resolve(done);
    await first;
    expect(calls).toHaveLength(2);

    document.run(setting(meter, "time", 300));
    const third = document.save();

    calls[1]?.resolve(done3);
    await second;
    expect(calls).toHaveLength(3);
    expect(calls[2]?.version).toBe("3");
    expect(state(standIn)).toBe("saving");

    calls[2]?.resolve({ saved: true, version: "4" });
    await third;
    expect(state(standIn)).toBe("saved");
  });

  it("sends no second request when nothing differs from what was just saved", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const calls = heldSaves(standIn);

    document.run(setting(meter, "time", 100));
    const first = document.save();
    document.run(setting(meter, "time", 200));
    document.undo();
    const second = document.save();

    calls[0]?.resolve(done);
    await Promise.all([first, second]);

    expect(calls).toHaveLength(1);
    expect(state(standIn)).toBe("saved");
  });

  it.each([
    [
      "refused",
      (call: ReturnType<typeof heldSaves>[number]) =>
        call.resolve({ saved: false, why: "refused", message: "No." }),
      "failed",
    ],
    [
      "changed-on-disk",
      (call: ReturnType<typeof heldSaves>[number]) =>
        call.resolve({
          saved: false,
          why: "changed-on-disk",
          message: "Someone else.",
        }),
      "changed-on-disk",
    ],
    [
      "rejected",
      (call: ReturnType<typeof heldSaves>[number]) =>
        call.reject(new Error("No server.")),
      "failed",
    ],
  ] as const)(
    "runs no follow-up when the running save is %s",
    async (_, finish, expectedFile) => {
      const standIn = await open();
      const { document } = standIn.studio;
      const calls = heldSaves(standIn);

      document.run(setting(meter, "time", 100));
      const first = document.save();
      document.run(setting(meter, "time", 200));
      const second = document.save();

      const call = calls[0];
      if (!call) throw new Error("Expected a save call.");
      finish(call);
      await Promise.all([first, second]);

      expect(calls).toHaveLength(1);
      expect(state(standIn)).toBe(expectedFile);
    },
  );

  it("drops a remembered follow-up when reload is called while a save runs", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const calls = heldSaves(standIn);

    document.run(setting(meter, "time", 100));
    const first = document.save();
    document.run(setting(meter, "time", 200));
    const second = document.save();
    standIn.storage.file = { ...standInGame, title: "Theirs" };
    const loading = document.reload();

    calls[0]?.resolve(done);
    await Promise.all([first, second, loading]);

    expect(calls).toHaveLength(1);
    expect(document.read()).toMatchObject({
      file: "saved",
      game: { title: "Theirs" },
    });
  });
});

describe("reloading", () => {
  it.each(["edit", "undo"])(
    "keeps history after an %s during a reload",
    async (change) => {
      const standIn = await open();
      const { document } = standIn.studio;
      document.run(setting(meter, "time", 100));
      standIn.storage.file = { ...standInGame, title: "Theirs" };
      const loading = document.reload();
      if (change === "edit") document.run(setting(meter, "time", 200));
      else {
        document.run(setting(meter, "time", 300));
        document.undo();
      }
      await loading;
      expect(document.read()).toMatchObject({
        file: "failed",
        game: { title: "Stand-in" },
        canUndo: true,
        canRedo: change === "undo",
      });
      expect(document.read().message).toContain(
        "changed while the file was loading",
      );
      if (change === "edit")
        expect(row(standIn.studio, "Meter", "time")?.value).toBe(200);
      await document.reload();
      expect(document.read().game.title).toBe("Theirs");
    },
  );
  it("accepts the loaded file after undo returns to the saved text", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    document.run(setting(meter, "time", 100));
    standIn.storage.file = { ...standInGame, title: "Theirs" };
    const loading = document.reload();
    document.undo();
    await loading;

    expect(document.read()).toMatchObject({
      file: "saved",
      game: { title: "Theirs" },
      canUndo: false,
      canRedo: false,
    });
    expect(document.read()).not.toHaveProperty("message");
  });
  it("takes the file and drops the changes and the undo list", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    document.run(setting(meter, "time", 100));
    document.run(setting(meter, "time", 200));
    document.undo();
    standIn.storage.file = { ...standInGame, title: "Theirs" };

    await document.reload();

    expect(document.read()).toMatchObject({
      file: "saved",
      game: { title: "Theirs" },
      canUndo: false,
      canRedo: false,
    });
  });

  it.each([
    [
      "the file cannot be read",
      (standIn: StandIn) => {
        standIn.storage.open = () => Promise.reject(new Error("Gone."));
      },
    ],
    [
      "the file is no game",
      (standIn: StandIn) => {
        standIn.storage.file = {};
      },
    ],
  ])("keeps the changes and the undo list when %s", async (_, breaks) => {
    const standIn = await open();
    const { document } = standIn.studio;
    document.run(setting(meter, "time", 100));
    breaks(standIn);

    await document.reload();

    expect(document.read()).toMatchObject({ file: "failed", canUndo: true });
    expect(document.read().message).toBeTruthy();
    expect(row(standIn.studio, "Meter", "time")?.value).toBe(100);
    document.undo();
    expect(document.read()).toMatchObject({ file: "saved", canRedo: true });
    expect(document.read()).not.toHaveProperty("message");
  });

  it("waits for a save that runs", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const answer = held(standIn);
    const saving = document.save();
    standIn.storage.file = { ...standInGame, title: "Theirs" };

    const loading = document.reload();
    await Promise.resolve();
    expect(document.read().game.title).toBe("Stand-in");
    answer(done);
    await Promise.all([saving, loading]);

    expect(document.read()).toMatchObject({
      file: "saved",
      game: { title: "Theirs" },
    });
  });
});

describe("following the document", () => {
  it("reads the same object until something changes", async () => {
    const standIn = await open();
    const { document } = standIn.studio;
    const seen: unknown[] = [];
    const stop = document.subscribe(() => {
      seen.push(document.read());
    });
    const first = document.read();
    expect(document.read()).toBe(first);

    document.run(setting(meter, "time", 100));
    expect(seen).toEqual([document.read()]);
    expect(document.read()).not.toBe(first);

    stop();
    document.undo();
    expect(seen).toHaveLength(1);
  });
});

describe("a file that changed on disk", () => {
  const later = [
    ["cannot be reached", () => Promise.reject(new Error("No server."))],
    [
      "refuses",
      () =>
        Promise.resolve<Saved>({
          saved: false,
          why: "refused",
          message: "No server.",
        }),
    ],
  ] as const;

  it.each(
    later.flatMap(([how, answer]) =>
      [true, false].map((undone) => ({ how, answer, undone })),
    ),
  )(
    "is still told when a later save $how, after an undo: $undone",
    async ({ answer, undone }) => {
      const standIn = await open();
      const { document } = standIn.studio;
      document.run(setting(meter, "time", 100));
      standIn.storage.answer = {
        saved: false,
        why: "changed-on-disk",
        message: "Someone else.",
      };
      await document.save();
      if (undone) document.undo();
      standIn.storage.save = answer;

      await document.save();

      expect(document.read()).toMatchObject({
        file: "changed-on-disk",
        message: "The file changed on disk. No server.",
      });

      await document.reload();
      expect(document.read().file).toBe("saved");
      expect(document.read()).not.toHaveProperty("message");
    },
  );
});
