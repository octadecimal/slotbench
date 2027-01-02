import type { Data } from "mechanaria-engine-core/contract";
import { afterEach, expect, it, vi } from "vitest";
import { createAssets } from "./index.ts";

afterEach(() => vi.unstubAllGlobals());

const level = (file: string) => ({ levels: [{ file }] });
const manifest = {
  images: {
    table: level("images/table.png"),
    slot: level("images/clear.png"),
    outline: level("images/clear.png"),
  },
  sounds: { chime: { ...level("sounds/chime.wav"), seconds: 1 } },
};

/** A server whose answers wait for the test. */
function serve() {
  const asked = new Map<string, (response: Response) => void>();
  vi.stubGlobal(
    "fetch",
    (url: URL) =>
      new Promise<Response>((resolve) => asked.set(url.href, resolve)),
  );
  const assets = createAssets(manifest, "https://play.example/game/");
  const heard: [string, Data][] = [];
  assets.running.listen((event, data) => heard.push([event, data]));
  const answer = (file: string, response: Response) =>
    asked.get(`https://play.example/game/${file}`)?.(response);
  return { ...assets, asked, heard, answer };
}

it("loads each file once, and says how far it is", async () => {
  const { load, system, running, asked, heard, answer } = serve();
  const loading = load();
  expect(asked.size).toBe(3);
  expect(running.read("progress")).toBe(0);
  expect(() => system.image("table")).toThrow("table");
  answer("images/table.png", new Response(new Uint8Array([1])));
  await vi.waitFor(() => expect(running.read("progress")).toBeCloseTo(1 / 3));
  expect(heard).toEqual([]);
  answer("images/clear.png", new Response(new Uint8Array([2])));
  answer("sounds/chime.wav", new Response(new Uint8Array([3])));
  await loading;
  expect(heard).toEqual([["loaded", {}]]);
  expect([...system.image("slot"), ...system.image("outline")]).toEqual([2, 2]);
  expect(system.sound("chime")).toEqual([[new Uint8Array([3])]]);
  expect(() => system.image("chime")).toThrow("chime");
});

it("goes on without a sound that is missing, and says which", async () => {
  const { load, system, running, heard, answer } = serve();
  const loading = load();
  answer("sounds/chime.wav", new Response("", { status: 404 }));
  answer("images/table.png", new Response(new Uint8Array([1])));
  answer("images/clear.png", new Response(new Uint8Array([2])));
  await loading;
  expect(heard).toEqual([
    ["failed", { file: "sounds/chime.wav" }],
    ["loaded", {}],
  ]);
  expect(running.read("progress")).toBe(1);
  expect(() => system.sound("chime")).toThrow("chime");
});

it("says which file is missing", async () => {
  const { load, heard, answer } = serve();
  const loading = load();
  answer("images/table.png", new Response("", { status: 404 }));
  await expect(loading).rejects.toThrow("images/table.png");
  expect(heard).toEqual([["failed", { file: "images/table.png" }]]);
});
