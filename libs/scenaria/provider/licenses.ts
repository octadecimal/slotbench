export type CommercialUse = 'yes' | 'no' | 'not checked';

export type ModelLicense = {
  readonly model: string;
  readonly family: string;
  readonly license: string;
  readonly commercialUse: CommercialUse;
  readonly note?: string;
};

const KNOWN_MODELS: readonly ModelLicense[] = [
  {
    model: 'flux1-dev-fp8.safetensors',
    family: 'FLUX.1 dev',
    license: 'FLUX.1 [dev] Non-Commercial License',
    commercialUse: 'no',
  },
  {
    model: 'flux1-dev-kontext_fp8_scaled.safetensors',
    family: 'FLUX.1 Kontext dev',
    license: 'FLUX.1 [dev] Non-Commercial License',
    commercialUse: 'no',
  },
  {
    model: 'flux1-dev-controlnet-union-pro-2.0.safetensors',
    family: 'FLUX.1-dev-ControlNet-Union-Pro-2.0',
    license: 'FLUX.1 [dev] Non-Commercial License',
    commercialUse: 'no',
  },
  {
    model: 'qwen_image_layered_fp8mixed.safetensors',
    family: 'Qwen-Image-Layered',
    license: 'Apache-2.0',
    commercialUse: 'yes',
  },
  {
    model: 'BiRefNet-general',
    family: 'BiRefNet',
    license: 'MIT',
    commercialUse: 'yes',
    note: 'Some training images are non-commercial; the author permits commercial use of the model, though some dispute that.',
  },
  {
    model: '4x-UltraSharp.pth',
    family: '4x-UltraSharp',
    license: 'Non-Commercial (4x-UltraSharp)',
    commercialUse: 'no',
  },
  {
    model: 'mask-composite',
    family: 'ComfyUI mask composite',
    license: 'Local operation (no model)',
    commercialUse: 'yes',
  },
  {
    model: 'none',
    family: 'Local processing',
    license: 'Local code (no model)',
    commercialUse: 'yes',
  },
];

const MODEL_LICENSES: ReadonlyMap<string, ModelLicense> = new Map(
  KNOWN_MODELS.map(entry => [entry.model, entry]),
);

/** Look up license and commercial-use status for a model identifier. */
export function lookupModelLicense(model: string): ModelLicense {
  return MODEL_LICENSES.get(model) ?? {
    model,
    family: 'unknown',
    license: 'not checked',
    commercialUse: 'not checked',
  };
}
