import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  moduleDescriptorSchema,
  type Json,
  type ModuleContext,
  type Running,
  type RunningSystem,
} from "mechanaria-engine-core/contract";
import { createStandInRandom } from "mechanaria-engine-core/systems/backend/random/stand-in";
import type { StoredRecord } from "mechanaria-engine-core/systems/backend/storage";
import { createStandInStorage } from "mechanaria-engine-core/systems/backend/storage/stand-in";
import { beforeEach, describe, expect, it } from "vitest";
import { session } from "./index.ts";

const { descriptor } = session;
let storage = createStandInStorage();
let running: Running;

const create = (settings: ModuleContext["settings"] = {}, seed = 1) => {
  const systems: readonly RunningSystem<unknown>[] = [
    storage,
    createStandInRandom(seed),
  ];
  return session.create({
    settings: {
      ...Object.fromEntries(
        Object.entries(descriptor.settings).map(([name, setting]) => [
          name,
          setting.default,
        ]),
      ),
      ...settings,
    },
    references: {},
    model: { read: () => null, subscribe: () => () => {} },
    word: (key) => key,
    system: <System>(contract: object) =>
      systems.find((one) => one.contract === contract)?.system as System,
  });
};
const start = (records: readonly StoredRecord[] = [], seed = 1) => {
  storage = createStandInStorage(records);
  running = create({}, seed);
};
beforeEach(() => start());

const sha256 = (id: string) =>
  `sha256:${createHash("sha256").update(id).digest("hex")}`;
const newId = async () => (await running.call("start"))["id"] as string;
const rules = {
  betLevels: ["100", "200", "500", "1000"],
  minimumSpinMs: 0,
  autoplay: false,
  quickStop: false,
  turbo: false,
};

it("replaces its draft among the samples of the core", () => {
  const draft = join(
    import.meta.dirname,
    "../../../../engine/core/schemas/samples/valid/backend/modules/session.json",
  );
  expect(
    moduleDescriptorSchema.parse(JSON.parse(readFileSync(draft, "utf8"))),
  ).toEqual(descriptor);
});

describe("a new session", () => {
  it("has an id for the player, and a fingerprint for everyone else", async () => {
    const started = await running.call("start");
    const id = started["id"] as string;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(started).toEqual({
      outcome: "new",
      id,
      session: sha256(id),
      credit: `${sha256(id)}-start`,
      startBalance: "100000",
    });
    expect(storage.system.records()).toEqual([
      {
        module: "session",
        version: 1,
        session: sha256(id),
        currency: "EUR",
        startBalance: "100000",
      },
    ]);
    expect(JSON.stringify(storage.system.records())).not.toContain(id);
  });

  it("is a different one each time", async () => {
    expect(await newId()).not.toBe(await newId());
  });

  it("is not there when it could not be recorded", async () => {
    const id = createStandInRandom(1);
    id.system.id();
    storage.failNext(new Error("the disk is full"));
    await expect(running.call("start")).rejects.toThrow("the disk is full");
    // The id that it would have had.
    expect(await running.call("find", { id: id.system.id() })).toEqual({
      known: false,
    });
  });
});

describe("the id of a session", () => {
  it("finds it again, also after a restart and by another graph", async () => {
    const id = await newId();
    const found = { known: true, session: sha256(id) };
    expect(await running.call("find", { id })).toEqual(found);
    expect(await create({}, 2).call("find", { id })).toEqual(found);
    start(storage.system.records(), 3);
    expect(await running.call("find", { id })).toEqual(found);
    expect(await running.call("start", { id })).toEqual({
      outcome: "resumed",
      id,
      session: sha256(id),
    });
    expect(storage.system.records()).toHaveLength(1);
  });

  it("finds nothing when nobody has it, or when it is a fingerprint", async () => {
    const id = await newId();
    for (const wrong of ["f".repeat(32), sha256(id), ""]) {
      expect(await running.call("start", { id: wrong })).toEqual({
        outcome: "unknown",
      });
      expect(await running.call("find", { id: wrong })).toEqual({
        known: false,
      });
    }
  });
});

describe("the message to the player", () => {
  it("holds the session, its balance and the rules", async () => {
    const id = await newId();
    const { answer } = await running.call("describe", { id, balance: "250" });
    expect(answer).toEqual({
      sessionId: id,
      balance: "250",
      currency: "EUR",
      language: "en",
      rules,
    });
  });

  it("holds the last round when there is one", async () => {
    const id = await newId();
    const lastRound: Json = {
      outcome: "pending",
      requestId: "request-1",
      bet: "100",
    };
    const { answer } = await running.call("describe", {
      id,
      balance: "0",
      lastRound,
    });
    expect(answer).toMatchObject({ lastRound });
  });

  it("keeps the currency that the session started with", async () => {
    const id = await newId();
    const later = create({ currency: "USD" }, 2);
    expect(
      (await later.call("describe", { id, balance: "1" }))["answer"],
    ).toMatchObject({ currency: "EUR" });
  });
});

describe("the rules", () => {
  it("allow a bet that is one of the levels", async () => {
    expect(running.read("rules")).toEqual(rules);
    for (const [bet, allowed] of [
      ["100", true],
      ["1000", true],
      ["150", false],
      ["10", false],
    ] as const) {
      expect(await running.call("checkBet", { bet })).toEqual({ allowed });
    }
  });

  it.each([
    [{ betLevels: "" }, "rules/betLevels/0"],
    [{ betLevels: "100 1.5" }, "rules/betLevels/1"],
    [{ betLevels: "200 100" }, "lowest to the highest"],
    [{ currency: "euro" }, "currency"],
    [{ language: "English" }, "language"],
    [{ minimumSpinMs: 0.5 }, "rules/minimumSpinMs"],
  ])("are refused at the start as %o", (settings, reason) => {
    expect(() => create(settings)).toThrow(reason);
  });
});

it("refuses a journal that starts a session twice", async () => {
  await newId();
  const [record] = storage.system.records();
  if (!record) throw new Error("Nothing was recorded.");
  expect(() => start([record, record])).toThrow("Record 2 starts a session");
});
