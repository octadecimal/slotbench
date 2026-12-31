import { createHash } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  rename,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { openGameFile } from "./game-file.ts";
import {
  canLinkFiles,
  makeRepository,
  sample,
  sampleText,
  temporaryFolder,
} from "./studio.test-support.ts";

const endings = [
  ["LF", "\n"],
  ["CRLF", "\r\n"],
] as const;

/** The sample with another stagger, which is on a line of its own. */
const withStagger = (text: string, stagger: number) =>
  text.replace('"stagger": 280', `"stagger": ${stagger}`);

const parse = (text: string): unknown => JSON.parse(text);

it.each(endings)(
  "writes nothing for an unchanged document, with %s line endings",
  async (_name, ending) => {
    const { repository, file } = await makeRepository(await sampleText(ending));
    const before = await readFile(file);
    const game = await openGameFile(repository, file);
    const { document, version } = await game.read();

    expect(await game.save(document, version)).toEqual({
      saved: true,
      version,
    });
    expect(await readFile(file)).toEqual(before);
  },
);

it("leaves an unchanged document alone, however the file is spaced", async () => {
  const squeezed = JSON.stringify(parse(await sampleText()));
  const { repository, file } = await makeRepository(squeezed);
  const game = await openGameFile(repository, file);
  const { document, version } = await game.read();

  await game.save(document, version);
  expect(await readFile(file, "utf8")).toBe(squeezed);
});

it.each(endings)(
  "changes only the line of a changed setting, and back, with %s line endings",
  async (_name, ending) => {
    const text = await sampleText(ending);
    const { repository, file } = await makeRepository(text);
    const game = await openGameFile(repository, file);
    const { version } = await game.read();

    const saved = await game.save(parse(withStagger(text, 200)), version);
    expect(await readFile(file, "utf8")).toBe(withStagger(text, 200));
    if (!saved.saved) throw new Error(saved.message);
    expect(saved.version).toBe((await game.read()).version);

    await game.save(parse(text), saved.version);
    expect(await readFile(file, "utf8")).toBe(text);
  },
);

it("counts another order of names as a change", async () => {
  const text = await sampleText();
  const { repository, file } = await makeRepository(text);
  const game = await openGameFile(repository, file);
  const { version } = await game.read();
  const { title, ...rest } = JSON.parse(text) as Record<string, unknown>;

  await game.save({ ...rest, title }, version);
  const written = await readFile(file, "utf8");
  expect(Object.keys(JSON.parse(written) as object).at(-1)).toBe("title");
});

it("saves a file whatever its name ends in", async () => {
  const text = await sampleText();
  const { repository } = await makeRepository();
  const file = join(repository, "games", "pocket-lines.game");
  await writeFile(file, text);
  const game = await openGameFile(repository, file);
  const { version } = await game.read();
  await game.save(parse(withStagger(text, 200)), version);
  expect(await readFile(file, "utf8")).toBe(withStagger(text, 200));
});

it("opens and saves a game that has problems of its own", async () => {
  // One root is not set, and one library does not exist.
  const text = (await sampleText())
    .replace(/"reels\.root": \{[^}]*\},\s*/, "")
    .replace("mechanaria-hud-frontend", "mechanaria-no-such-frontend");
  expect(text).not.toContain("reels.root");
  const { repository, file } = await makeRepository(text);
  const game = await openGameFile(repository, file);
  const { version } = await game.read();
  expect(await game.save(parse(withStagger(text, 200)), version)).toMatchObject(
    { saved: true },
  );
  expect(await readFile(file, "utf8")).toBe(withStagger(text, 200));
});

it("saves while the file is being read", async () => {
  const text = await sampleText();
  const { repository, file } = await makeRepository(text);
  const game = await openGameFile(repository, file);
  let { version } = await game.read();
  let saving = true;
  const readers = Array.from({ length: 8 }, async () => {
    while (saving) await game.read();
  });
  try {
    for (let stagger = 200; stagger < 208; stagger += 1) {
      const saved = await game.save(parse(withStagger(text, stagger)), version);
      if (!saved.saved) throw new Error(saved.message);
      ({ version } = saved);
    }
  } finally {
    saving = false;
    await Promise.all(readers);
  }
});

it("leaves no other file behind", async () => {
  const { repository, file } = await makeRepository();
  const game = await openGameFile(repository, file);
  const { version } = await game.read();
  await game.save(parse(withStagger(await sampleText(), 200)), version);
  expect(await readdir(join(repository, "games"))).toEqual(["game.json"]);
});

it("writes one of two saves that arrive together, and refuses the other", async () => {
  const text = await sampleText();
  const { repository, file } = await makeRepository(text);
  const game = await openGameFile(repository, file);
  const { version } = await game.read();

  const [first, second] = await Promise.all([
    game.save(parse(withStagger(text, 200)), version),
    game.save(parse(withStagger(text, 300)), version),
  ]);

  expect(first.saved).toBe(true);
  expect(second).toMatchObject({ saved: false, why: "changed-on-disk" });
  expect(await readFile(file, "utf8")).toBe(withStagger(text, 200));
});

it("saves again after a save that failed", async () => {
  const text = await sampleText();
  const { repository, file } = await makeRepository(text);
  const game = await openGameFile(repository, file);
  const { version } = await game.read();

  expect(await game.save({ title: "No game" }, version)).toMatchObject({
    saved: false,
    why: "refused",
  });
  expect(await game.save(parse(withStagger(text, 200)), version)).toMatchObject(
    { saved: true },
  );
});

it("does not bring back a file that was deleted", async () => {
  const text = await sampleText();
  const { repository, file } = await makeRepository(text);
  const game = await openGameFile(repository, file);
  const { version } = await game.read();
  await unlink(file);

  expect(await game.save(parse(withStagger(text, 200)), version)).toMatchObject(
    { saved: false, why: "changed-on-disk" },
  );
  expect(await readdir(join(repository, "games"))).toEqual([]);
});

it("refuses a file outside the repository", async () => {
  const { repository } = await makeRepository();
  const { file } = await makeRepository();
  await expect(openGameFile(repository, file)).rejects.toThrow(
    "outside the repository",
  );
  await expect(
    openGameFile(join(repository, "games"), join(repository, "copy.json")),
  ).rejects.toThrow();
});

it.runIf(canLinkFiles)(
  "refuses a link to a file outside the repository",
  async () => {
    const { repository } = await makeRepository();
    const { file } = await makeRepository();
    const link = join(repository, "link.json");
    await symlink(file, link, "file");
    await expect(openGameFile(repository, link)).rejects.toThrow(
      "outside the repository",
    );
  },
);

it("refuses a file in a folder that is a link out of the repository", async () => {
  const { repository } = await makeRepository();
  const other = await makeRepository();
  const link = join(repository, "linked");
  await symlink(join(other.repository, "games"), link, "junction");
  await expect(
    openGameFile(repository, join(link, "game.json")),
  ).rejects.toThrow("outside the repository");
});

it("writes nothing when a folder has become a link since the start", async () => {
  const text = await sampleText();
  const { repository, file } = await makeRepository(text);
  const outside = await temporaryFolder();
  const game = await openGameFile(repository, file);
  const { version } = await game.read();

  await rename(join(repository, "games"), join(repository, "before"));
  await writeFile(join(outside, "game.json"), text);
  await symlink(outside, join(repository, "games"), "junction");

  await expect(game.read()).rejects.toThrow("has moved");
  await expect(
    game.save(parse(withStagger(text, 200)), version),
  ).rejects.toThrow("has moved");
  expect(await readFile(join(outside, "game.json"), "utf8")).toBe(text);
});

it.runIf(canLinkFiles)(
  "follows a link that stays inside, and keeps it",
  async () => {
    const text = await sampleText();
    const { repository, file } = await makeRepository(text);
    await mkdir(join(repository, "links"));
    const link = join(repository, "links", "game.json");
    await symlink(file, link, "file");

    const game = await openGameFile(repository, link);
    const { version } = await game.read();
    await game.save(parse(withStagger(text, 200)), version);

    expect(await readFile(file, "utf8")).toBe(withStagger(text, 200));
    expect(await readdir(join(repository, "links"))).toEqual(["game.json"]);
    expect(await readFile(link, "utf8")).toBe(withStagger(text, 200));
  },
);

it.each([
  ["no JSON", "{", "is broken"],
  ["no game", '{ "title": "Pocket Lines" }\n', "is not a game"],
])("refuses a file that is %s", async (_name, content, why) => {
  const { repository, file } = await makeRepository(content);
  await expect(openGameFile(repository, file)).rejects.toThrow(why);
});

/** The hash that the page would have, had the server given the file out. */
const versionOf = async (file: string) =>
  createHash("sha256")
    .update(await readFile(file))
    .digest("hex");

/** Expects that a file is refused at the start, and later when it becomes like this. */
async function expectRefused(content: string | Buffer, why: string) {
  const { repository, file } = await makeRepository();
  const game = await openGameFile(repository, file);
  const { document } = await game.read();
  await writeFile(file, content);
  const before = await readFile(file);

  await expect(openGameFile(repository, file)).rejects.toThrow(why);
  await expect(game.read()).rejects.toThrow(why);
  await expect(
    game.save({ ...(document as object), title: "x" }, await versionOf(file)),
  ).rejects.toThrow(why);
  expect(await readFile(file)).toEqual(before);
}

it.each([
  [
    "a number that is too long",
    '"stagger": 280',
    '"stagger": 9007199254740993',
    "LINE has 9007199254740993, and the studio would write 9007199254740992.",
  ],
  [
    "a number with a needless zero",
    '"stagger": 280',
    '"stagger": 1.0',
    "LINE has 1.0, and the studio would write 1.",
  ],
  [
    "a number with a needless plus",
    '"stagger": 280',
    '"stagger": 1e+21',
    "LINE has 1e+21, and the studio would write 1e21.",
  ],
  [
    "such a number in the backend group",
    '"startBalance": "100000"',
    '"startBalance": 1e+21',
    "has 1e+21, and the studio would write 1e21.",
  ],
  [
    "a needless escape",
    '"startBalance": "100000"',
    '"startBalance": "\\u0031"',
    '"\\u0031", and the studio would write "1".',
  ],
  [
    "a name like a number, which moves to the front",
    '"win": "Win"',
    '"win": "Win", "1": "One"',
    'has "balance", and the studio would write "1".',
  ],
  [
    "a name that appears twice",
    '"title": "Pocket Lines"',
    '"title": "First", "title": "Pocket Lines"',
    'LINE has "First", and the studio would write "Pocket Lines".',
  ],
  [
    "the same entry twice",
    '"title": "Pocket Lines"',
    '"title": "Pocket Lines", "title": "Pocket Lines"',
    'LINE has "title", and the studio would write "math".',
  ],
])("refuses a file with %s", async (_name, now, then, why) => {
  const text = await sampleText();
  const place = text.indexOf(now);
  expect(place).toBeGreaterThan(0);
  const line = text.slice(0, place).split("\n").length;
  await expectRefused(
    text.replace(now, then),
    why.replace("LINE", `Line ${line}`),
  );
});

it("refuses a file that is not valid UTF-8", async () => {
  const [before = "", after = ""] = (await sampleText()).split("Pocket Lines");
  await expectRefused(
    Buffer.concat([
      Buffer.from(`${before}Caf`),
      Buffer.from([0xe9]),
      Buffer.from(after),
    ]),
    "not valid UTF-8",
  );
});

it("refuses a file with a byte order mark, which a save would lose", async () => {
  await expectRefused(`\uFEFF${await sampleText()}`, "is broken");
});

it("opens again whatever it has saved", async () => {
  const { repository, file } = await makeRepository();
  const game = await openGameFile(repository, file);
  const { document, version } = await game.read();
  // The numbers and texts that programs write in more than one way.
  const numbers = [
    1e21, 1.5e300, 1e-7, 5e-324, 1.7976931348623157e308, 123456789012345680000,
    9007199254740992, 0.1, -0, -1e-9, 100, 1.5,
  ];
  const texts = [
    ..."/\\\"'\n\t\0\u007f\u2028\uFEFF\u00e9",
    "\ud800",
    "\u{1f3b0}",
    "// a",
    "",
  ];
  const { frontend, ...rest } = document as {
    frontend: { children: { reelSet: { settings: object } } };
  };
  const { reelSet } = frontend.children;
  const words = Object.fromEntries([
    ...texts.map((text, index) => [`word-${index}`, text]),
    ...texts.filter((text) => text !== "").map((text) => [text, text]),
    ["10", "Ten"],
    ["2", "Two"],
  ]) as unknown;
  const changed = {
    ...rest,
    text: { en: words },
    frontend: {
      ...frontend,
      children: {
        ...frontend.children,
        reelSet: {
          ...reelSet,
          settings: Object.fromEntries(
            numbers.map((number, index) => [`number${index}`, number]),
          ) as unknown,
        },
      },
    },
  };

  const saved = await game.save(changed, version);
  if (!saved.saved) throw new Error(saved.message);
  const bytes = await readFile(file);
  for (const opened of [game, await openGameFile(repository, file)]) {
    const read = await opened.read();
    expect(read.version).toBe(saved.version);
    expect(JSON.stringify(read.document)).toBe(JSON.stringify(changed));
    expect(await opened.save(read.document, read.version)).toEqual(saved);
  }
  expect(await readFile(file)).toEqual(bytes);
});

it("opens every sample game", async () => {
  const names = await readdir(dirname(sample));
  expect(names).toEqual(["every-part.json", "pocket-lines.json"]);
  for (const name of names) {
    const { repository, file } = await makeRepository(
      await readFile(join(dirname(sample), name), "utf8"),
    );
    const { document, version } = await (
      await openGameFile(repository, file)
    ).read();
    expect(document).toBeTypeOf("object");
    expect(version).toBe(await versionOf(file));
  }
});
