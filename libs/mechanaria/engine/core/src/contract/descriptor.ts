import { z } from "zod";
import { orchestrationsSchema } from "./orchestration.ts";
import {
  fieldNameSchema,
  fieldsSchema,
  libraryNameSchema,
  moneySchema,
  nameSchema,
  parametersSchema,
  soundSchema,
  valueTypeSchema,
  versionSchema,
} from "./values.ts";

const title = z.string().min(1);
const about = z.string().optional();

/** What a module, a system and a group all offer an orchestration. */
const offer = {
  triggers: z
    .record(
      nameSchema,
      z.strictObject({
        about,
        with: parametersSchema,
        finishes: nameSchema.describe("The event that means it finished."),
      }),
    )
    .default({}),
  events: z
    .record(nameSchema, z.strictObject({ about, with: parametersSchema }))
    .default({}),
  reads: z
    .record(
      nameSchema,
      z.strictObject({ about, with: parametersSchema, gives: valueTypeSchema }),
    )
    .default({}),
};

export const settingSchema = z
  .discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("number"),
      title,
      about,
      default: z.number(),
      unit: z.string().optional(),
      min: z.number().optional(),
      max: z.number().optional(),
    }),
    z.strictObject({
      type: z.literal("money"),
      title,
      about,
      default: moneySchema.describe(
        "Whole minor units, as a string of digits.",
      ),
    }),
    z.strictObject({
      type: z.literal("boolean"),
      title,
      about,
      default: z.boolean(),
    }),
    z.strictObject({
      type: z.literal("choice"),
      title,
      about,
      options: z.array(z.string().min(1)).min(2),
      default: z.string(),
    }),
    z.strictObject({
      type: z.literal("text"),
      title,
      about,
      default: z.string(),
    }),
    z
      .strictObject({
        type: z.literal("word"),
        title,
        about,
        default: z.string(),
      })
      .describe("A key of the game's text table."),
    z
      .strictObject({
        type: z.literal("field"),
        title,
        about,
        of: valueTypeSchema,
        default: fieldNameSchema,
      })
      .describe("The model field that the module shows or follows."),
  ])
  .meta({ id: "Setting" });
export type Setting = z.infer<typeof settingSchema>;

export const referenceSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("element"),
      title,
      about,
      part: z
        .string()
        .min(1)
        .optional()
        .describe(
          "The part under the root that an empty reference takes. Only `root` has none.",
        ),
      optional: z
        .boolean()
        .optional()
        .describe("Whether the module can do without this element."),
    }),
    z.strictObject({
      kind: z.literal("sound"),
      title,
      about,
      optional: z
        .boolean()
        .optional()
        .describe("Whether most games leave it unset, which is then not said."),
    }),
  ])
  .meta({ id: "Reference" });
export type Reference = z.infer<typeof referenceSchema>;

export const moduleDescriptorSchema = z
  .strictObject({
    $schema: z.string().optional(),
    name: libraryNameSchema,
    version: versionSchema,
    title,
    about: z.string().min(1),
    settings: z.record(nameSchema, settingSchema).default({}),
    ...offer,
    references: z.record(nameSchema, referenceSchema).default({}),
    fields: fieldsSchema.describe(
      "Model fields the module needs that the engine does not declare.",
    ),
    orchestrations: orchestrationsSchema.describe(
      "Copied into the group when the module is added. The module is `self`.",
    ),
    template: z
      .strictObject({
        sounds: z
          .record(nameSchema, soundSchema.extend({ file: z.string().min(1) }))
          .default({})
          .describe(
            "By the sound reference each one fills. The file is in the module's library.",
          ),
        scene: z
          .array(z.never())
          .default([])
          .describe("Reserved for placeholder scene pieces. Always empty."),
      })
      .prefault({})
      .describe("Placeholders that are copied when the module is added."),
    drawnByCode: z
      .array(
        z.strictObject({
          what: z.string().min(1),
          until: z
            .string()
            .min(1)
            .describe("The Scenaria addition that ends it."),
          forEachSymbol: z
            .string()
            .min(1)
            .optional()
            .describe(
              "Element reference whose scene is checked for each symbol of the math.",
            ),
        }),
      )
      .default([]),
  })
  .meta({ title: "Module descriptor" });
export type ModuleDescriptor = z.infer<typeof moduleDescriptorSchema>;

export const systemDescriptorSchema = z
  .strictObject({
    $schema: z.string().optional(),
    name: nameSchema,
    about: z.string().min(1),
    ...offer,
  })
  .meta({ title: "System descriptor" });
export type SystemDescriptor = z.infer<typeof systemDescriptorSchema>;

/** The triggers, events and reads that a module, a system or a group offers. */
export type Offer = Pick<SystemDescriptor, "triggers" | "events" | "reads">;
