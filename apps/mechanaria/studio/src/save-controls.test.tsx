import { render } from "@testing-library/react";
import type { StudioDocument } from "mechanaria-studio-editing/document";
import { openStandIn } from "mechanaria-studio-editing/stand-in";
import type { Saved } from "mechanaria-studio-editing/storage";
import { describe, expect, it } from "vitest";
import { useFileShortcuts } from "./save-controls.tsx";

function Harness({ file }: { readonly file: StudioDocument | undefined }) {
  useFileShortcuts(file);
  return null;
}

function pressCtrlS() {
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    }),
  );
}

const settle = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const setTime = (value: number) => ({
  command: "set-setting" as const,
  at: { link: "frontend/children/meter", name: "time" },
  value,
});

describe("useFileShortcuts second Ctrl+S while saving", () => {
  it("runs one follow-up save when the first succeeds with a newer edit, even after several presses", async () => {
    const standIn = await openStandIn();
    const { document: doc } = standIn.studio;
    let saveCalls = 0;
    const resolvers: ((saved: Saved) => void)[] = [];
    standIn.storage.save = () => {
      saveCalls += 1;
      return new Promise((resolve) => {
        resolvers.push(resolve);
      });
    };

    render(<Harness file={doc} />);
    expect(doc.run(setTime(100))).toEqual([]);
    pressCtrlS();
    expect(saveCalls).toBe(1);

    expect(doc.run(setTime(200))).toEqual([]);
    pressCtrlS();
    pressCtrlS();
    pressCtrlS();
    expect(saveCalls).toBe(1);

    resolvers.shift()?.({ saved: true, version: "2" });
    await settle();
    expect(saveCalls).toBe(2);

    resolvers.shift()?.({ saved: true, version: "3" });
    await settle();
    expect(saveCalls).toBe(2);
    expect(doc.read().file).toBe("saved");
  });

  it("leaves an edit unsaved that was made after the last Ctrl+S", async () => {
    const standIn = await openStandIn();
    const { document: doc } = standIn.studio;
    let saveCalls = 0;
    let resolveFirst: ((saved: Saved) => void) | undefined;
    standIn.storage.save = () => {
      saveCalls += 1;
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    };

    render(<Harness file={doc} />);
    expect(doc.run(setTime(100))).toEqual([]);
    pressCtrlS();
    pressCtrlS();
    expect(doc.run(setTime(200))).toEqual([]);

    resolveFirst?.({ saved: true, version: "2" });
    await settle();
    expect(saveCalls).toBe(1);
    expect(doc.read().file).toBe("unsaved");
  });

  it.each(["refused", "changed-on-disk"] as const)(
    "does not run a second save when the first save ends as %s",
    async (why) => {
      const standIn = await openStandIn();
      const { document: doc } = standIn.studio;
      let saveCalls = 0;
      let resolveFirst: ((saved: Saved) => void) | undefined;
      standIn.storage.save = () => {
        saveCalls += 1;
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      };

      render(<Harness file={doc} />);
      expect(doc.run(setTime(100))).toEqual([]);
      pressCtrlS();
      expect(saveCalls).toBe(1);

      expect(doc.run(setTime(200))).toEqual([]);
      pressCtrlS();

      resolveFirst?.({ saved: false, why, message: "Not saved." });
      await settle();
      expect(saveCalls).toBe(1);
    },
  );

  it("does not run a second save after a reload", async () => {
    const standIn = await openStandIn();
    const { document: doc } = standIn.studio;
    let saveCalls = 0;
    let resolveFirst: ((saved: Saved) => void) | undefined;
    standIn.storage.save = () => {
      saveCalls += 1;
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    };

    render(<Harness file={doc} />);
    expect(doc.run(setTime(100))).toEqual([]);
    pressCtrlS();
    expect(doc.run(setTime(200))).toEqual([]);
    pressCtrlS();

    const reloading = doc.reload();
    resolveFirst?.({ saved: true, version: "2" });
    await reloading;
    await settle();
    expect(saveCalls).toBe(1);
  });

  it("does not run a second save after the document is closed", async () => {
    const standIn = await openStandIn();
    const { document: doc } = standIn.studio;
    let saveCalls = 0;
    let resolveFirst: ((saved: Saved) => void) | undefined;
    standIn.storage.save = () => {
      saveCalls += 1;
      return new Promise((resolve) => {
        resolveFirst = resolve;
      });
    };

    const { unmount } = render(<Harness file={doc} />);
    expect(doc.run(setTime(100))).toEqual([]);
    pressCtrlS();
    expect(doc.run(setTime(200))).toEqual([]);
    pressCtrlS();

    unmount();
    resolveFirst?.({ saved: true, version: "2" });
    await settle();
    expect(saveCalls).toBe(1);
  });
});
