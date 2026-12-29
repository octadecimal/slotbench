import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  libraryGroupSchema,
  moduleDescriptorSchema,
  systemDescriptorSchema,
} from "../contract/index.ts";
import { gameSchema, pageSchema } from "./index.ts";
import { samplesIn, schemas } from "./samples.test-support.ts";

const files = {
  module: moduleDescriptorSchema,
  system: systemDescriptorSchema,
  group: libraryGroupSchema,
  game: gameSchema,
  page: pageSchema,
};

describe.each(Object.entries(files))("%s.schema.json", (kind, schema) => {
  const file = new URL(`${kind}.schema.json`, schemas);

  // To write the files again: corepack pnpm exec vitest run --update
  it("matches the TypeScript", async () => {
    const json = z.toJSONSchema(schema, { io: "input" });
    await expect(
      await format(JSON.stringify(json), { parser: "json" }),
    ).toMatchFileSnapshot(fileURLToPath(file));
  });

  it("refuses the samples that break the schema, and only those", () => {
    const committed = new Ajv2020({ strict: false }).compile(
      JSON.parse(readFileSync(file, "utf8")) as object,
    );
    for (const { name, json } of samplesIn(`invalid/${kind}`)) {
      const { document, fails } = json as {
        document: unknown;
        fails: { rule: unknown };
      };
      expect([name, committed(document)]).toEqual([
        name,
        fails.rule !== "schema",
      ]);
    }
  });
});
