import { z } from "zod";
import { orchestrationsSchema } from "./orchestration.ts";
import {
  fieldsSchema,
  libraryNameSchema,
  nameSchema,
  parametersSchema,
  sceneIdSchema,
  soundIdSchema,
  versionSchema,
} from "./values.ts";

const title = z.string().min(1);

const note = z
  .string()
  .optional()
  .describe("Why it points here, when that is not the default.");

export const elementLinkSchema = z.strictObject({
  scene: sceneIdSchema,
  element: z.string().min(1),
  note,
});
export const soundLinkSchema = z.strictObject({ sound: soundIdSchema, note });

export const referenceTargetSchema = z
  .union([elementLinkSchema, soundLinkSchema])
  .meta({ id: "ReferenceTarget" });
export type ReferenceTarget = z.infer<typeof referenceTargetSchema>;

const pathSchema = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/);

export const linkSchema = z
  .strictObject({
    title: title.optional(),
    library: libraryNameSchema,
    version: versionSchema,
    settings: z
      .record(pathSchema, z.union([z.string(), z.number(), z.boolean()]))
      .default({})
      .describe("Only the ones that differ from their defaults."),
    references: z
      .record(pathSchema, referenceTargetSchema)
      .default({})
      .describe(
        "By name, such as `root`. For a group, by child and name, such as `counter.root`.",
      ),
    orchestrations: orchestrationsSchema.describe(
      "The group's orchestrations that this game replaces.",
    ),
  })
  .meta({ id: "Link" });
export type Link = z.infer<typeof linkSchema>;

export const groupSchema = z
  .strictObject({
    get children() {
      return z.record(nameSchema, childSchema).default({});
    },
    triggers: z
      .record(
        nameSchema,
        z.strictObject({
          about: z.string().optional(),
          with: parametersSchema,
          finishes: nameSchema.describe(
            "The group announces this event when its orchestrations for the trigger have finished.",
          ),
        }),
      )
      .default({})
      .describe("The group's own triggers, which its orchestrations answer."),
    exposes: z
      .strictObject({
        triggers: z
          .record(
            nameSchema,
            z.strictObject({ child: nameSchema, trigger: nameSchema }),
          )
          .default({}),
        events: z
          .record(
            nameSchema,
            z.strictObject({ child: nameSchema, event: nameSchema }),
          )
          .default({}),
        reads: z
          .record(
            nameSchema,
            z.strictObject({ child: nameSchema, read: nameSchema }),
          )
          .default({}),
        settings: z
          .record(
            nameSchema,
            z.strictObject({ child: nameSchema, setting: pathSchema }),
          )
          .default({}),
        children: z
          .record(nameSchema, nameSchema)
          .default({})
          .describe("Whole children, by the name they have outside."),
      })
      .prefault({})
      .describe("Everything else in the group is out of reach."),
    fields: fieldsSchema,
    orchestrations: orchestrationsSchema,
    locked: z
      .boolean()
      .default(false)
      .describe(
        "Its settings are open. Its orchestrations cannot be replaced.",
      ),
  })
  .meta({ id: "Group" });
export type Group = z.infer<typeof groupSchema>;

const childSchema = z
  .union([linkSchema, z.strictObject({ title, group: groupSchema })])
  .describe("A module or a library group by its link, or a group of its own.")
  .meta({ id: "Child" });
export type Child = z.infer<typeof childSchema>;

export const libraryGroupSchema = groupSchema
  .extend({
    $schema: z.string().optional(),
    name: libraryNameSchema,
    version: versionSchema,
    title,
    about: z.string().min(1),
  })
  .meta({ title: "Library group" });
export type LibraryGroup = z.infer<typeof libraryGroupSchema>;
