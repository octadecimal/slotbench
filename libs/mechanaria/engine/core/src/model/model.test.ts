import { describe, expect, it } from "vitest";
import type { Fields, Json, ModelReader } from "../contract/index.ts";
import { engineFields } from "../engine/index.ts";
import { createModel, type Model } from "./index.ts";

const fields: Fields = {
  ...engineFields,
  "shown.grid": { type: "data", start: [["A"], ["B"]] },
};

/** Notes the values a subscriber sees, each time it is told. */
function follow({ reader }: Model, ...names: string[]) {
  const seen: Json[] = [];
  const stop = reader.subscribe(names, () => {
    seen.push(names.map((name) => reader.read(name)));
  });
  return { seen, stop };
}

describe("fields", () => {
  it("start as declared, and hold what is written", () => {
    const model = createModel(fields);
    expect(model.reader.read("shown.grid")).toEqual([["A"], ["B"]]);
    model.write("lifecycle", "waiting");
    expect(model.reader.read("lifecycle")).toBe("waiting");
  });

  it("keep the settled and the shown value apart", () => {
    const model = createModel(fields);
    const shown = follow(model, "shown.win");
    model.write("settled.win", "500");
    expect(model.reader.read("shown.win")).toBe("0");
    expect(shown.seen).toEqual([]);
    model.write("shown.win", "500");
    expect(model.reader.read("shown.win")).toBe("500");
  });

  it("refuse a value of another type, and keep the old one", () => {
    const model = createModel(fields);
    expect(() => model.write("shown.win", 500)).toThrow("shown.win");
    expect(() => model.write("shown.win", "5.00")).toThrow("money");
    expect(model.reader.read("shown.win")).toBe("0");
    expect(() =>
      createModel({ win: { type: "money", start: "none" } }),
    ).toThrow("win");
  });

  it("exist only when declared", () => {
    const model = createModel(fields);
    for (const name of ["shown.prize", "shown", "constructor"]) {
      expect(() => model.reader.read(name)).toThrow(name);
      expect(() => model.write(name, "1")).toThrow(name);
      expect(() => model.reader.subscribe([name], () => {})).toThrow(name);
    }
  });
});

describe("a module", () => {
  it("fails when it tries to write", () => {
    const { reader } = createModel(fields);
    const cheat = reader as unknown as Model & { read: unknown };
    expect(() => cheat.write("shown.win", "9")).toThrow(TypeError);
    expect(() => (cheat.read = () => "9")).toThrow(TypeError);
    const grid = reader.read("shown.grid") as string[][];
    expect(() => grid.push(["C"])).toThrow(TypeError);
    expect(() => (grid[0] = ["C"])).toThrow(TypeError);
    expect(() => grid[0]?.push("C")).toThrow(TypeError);
    expect(reader.read("shown.win")).toBe("0");
    expect(reader.read("shown.grid")).toEqual([["A"], ["B"]]);
  });

  it("cannot be handed the whole model by mistake", () => {
    // @ts-expect-error The model is not its own reader.
    const reader: ModelReader = createModel(fields);
    expect(Object.keys(reader)).not.toContain("read");
  });

  it("cannot change a value it passed on", () => {
    const model = createModel(fields);
    const grid = [["C"]];
    model.write("shown.grid", grid);
    grid[0]?.push("D");
    expect(model.reader.read("shown.grid")).toEqual([["C"]]);
  });
});

describe("subscribers", () => {
  it("hear a change of any of their fields, after it", () => {
    const model = createModel(fields);
    const { seen, stop } = follow(model, "shown.win", "lifecycle");
    model.write("shown.win", "5");
    model.write("settled.win", "5");
    model.write("lifecycle", "presenting");
    stop();
    model.write("shown.win", "6");
    expect(seen).toEqual([
      ["5", "loading"],
      ["5", "presenting"],
    ]);
  });

  it("hear nothing when the value stays the same", () => {
    const model = createModel(fields);
    const { seen } = follow(model, "shown.grid");
    model.write("shown.grid", [["A"], ["B"]]);
    expect(seen).toEqual([]);
  });

  it("may stop themselves and each other while they are told", () => {
    const model = createModel(fields);
    const told: string[] = [];
    const stopFirst = model.reader.subscribe(["lifecycle"], () => {
      told.push("first");
      stopFirst();
      stopSecond();
    });
    const stopSecond = model.reader.subscribe(["lifecycle"], () => {
      told.push("second");
    });
    model.write("lifecycle", "waiting");
    model.write("lifecycle", "idle");
    expect(told).toEqual(["first"]);
  });

  it("that join while others are told hear the next change", () => {
    const model = createModel(fields);
    const told: Json[] = [];
    let joined = false;
    model.reader.subscribe(["lifecycle"], () => {
      if (joined) return;
      joined = true;
      model.reader.subscribe(["lifecycle"], () => {
        told.push(model.reader.read("lifecycle"));
      });
    });
    model.write("lifecycle", "waiting");
    model.write("lifecycle", "idle");
    expect(told).toEqual(["idle"]);
  });

  it("all see the newest value when one of them causes a write", () => {
    const model = createModel(fields);
    model.reader.subscribe(["settled.win"], () => {
      model.write("shown.win", "5");
      model.write("settled.win", "7");
    });
    const { seen } = follow(model, "settled.win", "shown.win");
    model.write("settled.win", "5");
    // Told once for all of it, and never of a value that is already old.
    expect(seen).toEqual([["7", "5"]]);
  });

  it("are all told when one fails, and the writer hears of the failure", () => {
    const model = createModel(fields);
    model.reader.subscribe(["lifecycle"], () => {
      throw new Error("no such element");
    });
    const { seen } = follow(model, "lifecycle");
    expect(() => model.write("lifecycle", "waiting")).toThrow(
      "no such element",
    );
    expect(seen).toEqual([["waiting"]]);
    expect(() => model.write("shown.win", "1")).not.toThrow();
  });

  it("tells subscribers in subscription order when writeMany changes several fields", () => {
    const model = createModel(fields);
    const order: string[] = [];
    model.reader.subscribe(["shown.win"], () => order.push("first"));
    model.reader.subscribe(["settled.win"], () => order.push("second"));
    model.writeMany({ "settled.win": "5", "shown.win": "5" });
    expect(order).toEqual(["first", "second"]);
  });
});
