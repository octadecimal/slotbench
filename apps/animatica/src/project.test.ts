import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.entries(value).find(([entryKey]) => entryKey === key)?.[1];
}

describe("animatica project configuration", () => {
  test("excludes nested trials from studio inputs and format command", () => {
    const raw = readFileSync(
      resolve(import.meta.dirname, "../project.json"),
      "utf8",
    );
    const parsed: unknown = JSON.parse(raw);
    const studio = field(field(parsed, "namedInputs"), "studio");
    expect(Array.isArray(studio)).toBe(true);
    expect(studio).toContain("!{projectRoot}/trials/**/*");
    expect(studio).not.toContain("library");

    const format = field(field(parsed, "targets"), "format");
    expect(field(format, "command")).toContain('"!trials/**"');
  });
});
