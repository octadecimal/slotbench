import { request as rawRequest } from "node:http";
import { expect, test } from "@playwright/test";

test("serves a checked manifest and only the files it names", async ({
  request,
  baseURL,
}) => {
  const game = await request.get("/game/game.json");
  expect(game.status()).toBe(200);
  expect(await game.json()).toMatchObject({ title: "Pocket Lines" });
  const manifest = await request.get("/game/assets/manifest.json");
  expect(manifest.status()).toBe(200);
  const { images, sounds } = (await manifest.json()) as Record<
    "images" | "sounds",
    Record<string, { levels: { file: string }[] }>
  >;
  const files = [...Object.values(images), ...Object.values(sounds)].flatMap(
    ({ levels }) => levels.map(({ file }) => file),
  );
  expect(files.length).toBeGreaterThan(0);
  for (const file of files)
    expect((await request.get(`/game/assets/${file}`)).status()).toBe(200);
  for (const file of ["scene/scene.json", "math/facts.json"]) {
    expect((await request.get(`/game/${file}`)).status()).toBe(200);
  }
  if (!baseURL) throw new Error("The test needs the address of the client.");
  for (const path of [
    "/game/./game.json",
    "/game/assets/../game.json",
    "/game/assets/%2e%2e/game.json",
    "/game/assets/..\\game.json",
    "/game/C:/game.json",
    "/game/math/identity.json",
    "/game/math/README.md",
    "/game/math/pocket-lines.tar",
  ]) {
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const ask = rawRequest(baseURL, { path }, (answer) => {
        answer.resume();
        resolve(answer.statusCode);
      });
      ask.on("error", reject);
      ask.end();
    });
    expect(status, path).toBe(404);
  }
});
