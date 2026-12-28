import {
  createRunning,
  defineModule,
  type Json,
} from "mechanaria-engine-core/contract";
import { formatMoney, languagesForIntl } from "mechanaria-engine-core/money";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };

// The height of the letters, in scene pixels. The stage makes long text smaller.
const wordLook = { size: 24, color: "#a9c6c0" };
// The amount of a counter looks the same.
const valueLook = { size: 34, color: "#ffffff" };
/** What a long value leaves free at each side of its element. */
const margin = 12;

export const label = defineModule(descriptor, (context, descriptor) => {
  const { model, references, settings } = context;
  const onStage = context.system(stage);
  const field = settings["shows"] as string;
  const format = settings["format"];

  const word = onStage.element(references["word"])?.attachText(wordLook);
  const plate =
    format === "none" ? undefined : onStage.element(references["value"]);
  const value = plate?.attachText({
    ...valueLook,
    within: (rest) => ({
      ...rest,
      x: rest.x + margin,
      width: rest.width - 2 * margin,
    }),
  });

  const written = (shown: Json, language: string): string => {
    if (format === "number") {
      return new Intl.NumberFormat(languagesForIntl(language)).format(
        shown as number,
      );
    }
    if (format === "money") {
      const currency = model.read("session.currency") as string;
      return formatMoney(shown as string, { currency, language });
    }
    return typeof shown === "string" ? shown : JSON.stringify(shown);
  };
  const draw = () => {
    const language = model.read("session.language") as string;
    // Before the session starts, nobody knows how to say it.
    const isKnown = language !== "";
    word?.write(isKnown ? context.word(settings["word"] as string) : "");
    value?.write(isKnown ? written(model.read(field), language) : "");
  };
  draw();
  model.subscribe(["session.language", "session.currency", field], draw);

  return createRunning(descriptor, () => ({ triggers: {}, snap: draw }));
});
