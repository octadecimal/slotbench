# `@slotbench/pictures`

Shared Node library for Animatica's animation picture jobs, built on top of `@slotbench/image-host`.
Scenaria does not import this package, so changes here do not deploy Scenaria.

## Jobs and versions

| Job                 | ID               | Version | Purpose                                                                                        |
| ------------------- | ---------------- | ------: | ---------------------------------------------------------------------------------------------- |
| Redraw neutral pose | `redraw-neutral` |       1 | Kontext redraw in a neutral rig-reference pose with two seeds and two results                  |
| Find parts          | `find-parts`     |       1 | SAM 3.1 part masks from names and optional pixel points, keeping all claims and doubt          |
| Paint in behind cut | `paint-in`       |       1 | FLUX masked fill of a narrow strip or hidden area, premultiplied inside mask and exact outside |
| Make frames         | `make-frames`    |       1 | Wan 2.1 video burst (`4n + 1` frames) or Flux + BiRefNet turning coin, trimmed and packed      |

Every job takes decoded pixels (`PixelPicture`) and masks (`MaskPicture`) of the same size, lays transparent inputs on `TRIAL_BACKDROP_RGB` (`rgb(155, 158, 162)` from `C:/code/animatica-trial/evidence/redraw/fox-original.png`) when encoding PNGs for `LoadImage`, checks all required models before any upload, and never downloads models automatically.

### Side convention and SAM 3.1 points

- `find-parts` uses `sideConvention: "viewer"` (`left` = viewer's left / smaller `x`, `right` = viewer's right / larger `x`).
- `SAM3_Detect` in this ComfyUI inventory accepts `positive_coords` and `negative_coords` as JSON strings (`[{"x": int, "y": int}, ...]`). When a part supplies positive points, `find-parts` omits `CLIPTextEncode` and `conditioning` so point prompts replace text search rather than unioning with it; negative points without a positive point are rejected.
- Every part's full `claimedMask`/`claimedArea`, `exclusiveMask`/`exclusiveArea`, `state` (`"found"`, `"unclear"`, `"missing"`), and `reasons` (`"duplicate"`, `"mostly-shared"`, `"side-contradicted"`, `"side-unconfirmed"`, `"points-missed"`) are returned alongside `overlaps`, `duplicatePairs` (`sharedArea / unionArea >= 0.9`), and `unclaimed`. Part names must be unique ignoring case. Sided parts without points require a reliable counterpart (no `duplicate`, `mostly-shared`, or `points-missed` on the counterpart) whose area ratio (`smaller / larger`) is at least `MIN_SIDE_COUNTERPART_AREA_RATIO` (`0.1`) and whose centers lie the right way round (left smaller `x` than right); names with multiple side words (such as `left-arm-left`) are `side-unconfirmed` without points. Pointed parts are confirmed when their claimed mask contains at least one positive point and no negative point.

### Transparency for frame sheets

- **Bursts (`makeFramesBurst`):** uses **brightness extraction** (`extractBrightnessAlpha`: `peak = max(R, G, B)`, `alpha = max(0, peak - 12)`, `color = round(color * 255 / peak)`) with `blend: "add"`. The trial showed brightness extraction preserves thin glowing sparks and requires no second BiRefNet pass over 25 frames.
- **Turning objects (`makeFramesTurn`):** uses **BiRefNet** (`removeBackground` from `@slotbench/image-host`) with `blend: "normal"` on the single generated picture before rendering foreshortened turning frames with bilinear sampling, mirrored back face, and ridged edge.

## Required host nodes and models

| Job                                                           | Required nodes                                                                                                                                                                                   | Model file under `models/`                                                                                                                 |                                         Bytes |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------: |
| `redraw-neutral`                                              | `LoadImage`, `CheckpointLoaderSimple`, `UNETLoader`, `CLIPTextEncode`, `FluxGuidance`, `VAEEncode`, `ReferenceLatent`, `EmptySD3LatentImage`, `KSampler`, `VAEDecode`, `ImageBatch`, `SaveImage` | `checkpoints/flux1-dev-fp8.safetensors`, `diffusion_models/flux1-dev-kontext_fp8_scaled.safetensors`                                       |             17,246,524,772 and 11,904,640,136 |
| `paint-in`                                                    | `LoadImage`, `CheckpointLoaderSimple`, `CLIPTextEncode`, `FluxGuidance`, `VAEEncode`, `ImageToMask`, `SetLatentNoiseMask`, `KSampler`, `VAEDecode`, `SaveImage`                                  | `checkpoints/flux1-dev-fp8.safetensors`                                                                                                    |                                17,246,524,772 |
| `find-parts`                                                  | `LoadImage`, `CheckpointLoaderSimple`, `CLIPTextEncode`, `SAM3_Detect`, `MaskToImage`, `ImageBatch`, `SaveImage`                                                                                 | `checkpoints/sam3.1_multiplex_fp16.safetensors`                                                                                            |                                 1,745,546,848 |
| `find-parts` (opaque input) / `make-frames` (coin BG removal) | `LoadImage`, `BiRefNetRMBG`, `MaskToImage`, `SaveImage`                                                                                                                                          | `rmbg/BiRefNet/BiRefNet-general.safetensors`, `rmbg/BiRefNet/birefnet.py`, `rmbg/BiRefNet/BiRefNet_config.py`, `rmbg/BiRefNet/config.json` |                         884,878,856 (weights) |
| `make-frames` (coin generation)                               | `CheckpointLoaderSimple`, `CLIPTextEncode`, `FluxGuidance`, `EmptySD3LatentImage`, `KSampler`, `VAEDecode`, `SaveImage`                                                                          | `checkpoints/flux1-dev-fp8.safetensors`                                                                                                    |                                17,246,524,772 |
| `make-frames` (burst)                                         | `UNETLoader`, `CLIPLoader`, `VAELoader`, `CLIPTextEncode`, `EmptyHunyuanLatentVideo`, `ModelSamplingSD3`, `KSampler`, `VAEDecode`, `SaveImage`                                                   | `diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors`, `text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`, `vae/wan_2.1_vae.safetensors` | 2,838,303,560, 6,735,906,897, and 253,815,318 |

## Delivery encoding settings and trial sizes

`packCutParts` packs cut parts onto even coordinates with 2 px borders for half-size encoding and returns `packedById[part.id]` (`{ size, region }`) for every part. `@slotbench/motion/build`'s `buildRig` uses its own tighter packer, so whoever stores our packed picture and effects puts `packed.packedById[part.id]` into each rig part's `packed` field in place of the values from `buildRig`.

`encodeDeliveryVariants`, `encodeSheetDeliveryVariants`, and `encodePackedPartsDeliveryVariants` encode WebP (`quality: 82`, `alphaQuality: 90`, `effort: 4`) and AVIF (`quality: 55`, `effort: 4`) at full size and half size (`lanczos3` resize, per-cell/per-part to prevent neighbor bleed) without modifying or replacing originals:

| Trial picture          | Dimensions | Original PNG | Full WebP | Full AVIF | Half WebP | Half AVIF |
| ---------------------- | ---------- | -----------: | --------: | --------: | --------: | --------: |
| `generated-wizard.png` | 1544 × 772 |    597,707 B |  48,548 B |  26,966 B |  23,218 B |  13,955 B |
| `mascot-2-8-0.png`     | 768 × 768  |    753,015 B |  28,684 B |  18,612 B |  11,570 B |   7,545 B |
| `coin-mask-12-0.png`   | 768 × 768  |  1,650,501 B |  82,748 B |  50,322 B |  25,922 B |  13,700 B |

## Reduced test fixtures (`src/fixtures/`)

- `fox-seam-source.webp`, `fox-seam-mask.webp`, `fox-seam-fill.webp`: 128 × 128 crop around `(323, 323)` from `C:/code/animatica-trial/evidence/redraw/fox-segment-8-0.png`, `evidence/parts/fox-joints.png`, and `evidence/parts/fox-fill-8-0.png`.
- `fox-fg-alpha.webp`, `fox-sam-*.webp`: 1-channel lossless WebP masks from `evidence/redraw/fox-segment-8-0.png` and `evidence/parts/fox-sam-*.png`.
- `robot-fg-alpha.webp`, `robot-sam-*.webp`: 1-channel lossless WebP masks from `evidence/parts/robot-segment-8-0.png` and `evidence/parts/robot-sam-all-*.png`.
- `coin-96.webp`, `explosion-96.webp`: 96 × 96 reduced frames from `evidence/effects/coin-mask-12-0.png` and `evidence/effects/explosion-2-10-3.png`.

## Desktop CLI commands

Run on Desktop beside ComfyUI (`--host http://127.0.0.1:8188` by default), writing output images, timing, and `/system_stats` VRAM samples (`highestSeenInSamplesBytes`) into `report.json` under `--out`:

```sh
node libs/shared/pictures/dist/cli.js redraw-neutral --input C:/code/animatica-trial/evidence/redraw/fox-original.png --out out/redraw
node libs/shared/pictures/dist/cli.js find-parts --input C:/code/animatica-trial/evidence/parts/fox.png --foreground C:/code/animatica-trial/evidence/redraw/fox-segment-8-0.png --out out/parts [--points points.json]
node libs/shared/pictures/dist/cli.js paint-in --input C:/code/animatica-trial/evidence/parts/fox.png --mask C:/code/animatica-trial/evidence/parts/fox-joints.png --out out/paint
node libs/shared/pictures/dist/cli.js make-frames --count 16 --width 320 --height 320 --out out/frames
node libs/shared/pictures/dist/cli.js coin --out out/coin
```

`find-parts --points <file.json>` takes a JSON object mapping part names to `{ "positive": [{ "x": 120, "y": 240 }], "negative": [{ "x": 300, "y": 240 }] }` (pixel coordinates within the picture). Unknown part names, malformed files, negative points without a positive point, and out-of-bounds coordinates fail with a clear error.

Note: `make-frames` burst sheets use `blend: "add"`, which `@slotbench/motion` cannot store in its motion format yet.
