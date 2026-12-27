# `@slotbench/pictures`

Shared Node library for Animatica's animation picture jobs, built on top of `@slotbench/image-host`.
Scenaria does not import this package, so changes here do not deploy Scenaria.

## Jobs and versions

| Job                 | ID               | Version | Purpose                                                                                |
| ------------------- | ---------------- | ------: | -------------------------------------------------------------------------------------- |
| Redraw neutral pose | `redraw-neutral` |       1 | Kontext redraw in a neutral rig-reference pose with two seeds and two results          |
| Find parts          | `find-parts`     |       1 | SAM 3.1 part masks from names and optional pixel points, keeping all doubt as doubt    |
| Paint in behind cut | `paint-in`       |       1 | FLUX masked fill of a narrow strip or hidden area, preserving every outside byte       |
| Make frames         | `make-frames`    |       1 | Wan 2.1 video burst or Flux + BiRefNet turning object, trimmed and packed into a sheet |

Every job is split into a pure `build*Job` function returning an `@slotbench/image-host` job and a pure `parse*Result` function over its checked pictures. High-level runners call `host.checkDependencies(...)` before submitting any prompt and never download models automatically.

### Side convention and SAM 3.1 points

- `find-parts` uses `sideConvention: "viewer"` (`left` = viewer's left / smaller `x`, `right` = viewer's right / larger `x`).
- `SAM3_Detect` in this ComfyUI inventory accepts `positive_coords` and `negative_coords` as JSON strings (`[{"x": int, "y": int}, ...]`).
- Unclaimed foreground pixels, overlapping pixels, equal-area part pairs, and unfound parts are all reported explicitly; no nearest-neighbor guess is ever filled in.

### Transparency for frame sheets

- **Bursts (`makeFramesBurst`):** uses **brightness extraction** (`extractBrightnessAlpha`) from a pure-black backdrop rather than BiRefNet. The trial showed brightness extraction preserves thin glowing sparks and requires no second BiRefNet pass over 25 frames, whereas BiRefNet softens sparks and smoke edges.
- **Turning objects (`makeFramesTurn`):** uses **BiRefNet** (`removeBackground` from `@slotbench/image-host`) on the single generated picture before rendering foreshortened turning frames.

## Required host nodes and models

| Job                               | Required nodes                                                                                                                                                                                   | Model file under `models/`                                                                           |                             Bytes |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------: |
| `redraw-neutral`                  | `LoadImage`, `CheckpointLoaderSimple`, `UNETLoader`, `CLIPTextEncode`, `FluxGuidance`, `VAEEncode`, `ReferenceLatent`, `EmptySD3LatentImage`, `KSampler`, `VAEDecode`, `ImageBatch`, `SaveImage` | `checkpoints/flux1-dev-fp8.safetensors`, `diffusion_models/flux1-dev-kontext_fp8_scaled.safetensors` | 17,246,524,772 and 11,904,640,136 |
| `paint-in`                        | `LoadImage`, `CheckpointLoaderSimple`, `CLIPTextEncode`, `FluxGuidance`, `VAEEncode`, `ImageToMask`, `SetLatentNoiseMask`, `KSampler`, `VAEDecode`, `SaveImage`                                  | `checkpoints/flux1-dev-fp8.safetensors`                                                              |                    17,246,524,772 |
| `make-frames` (turn + BG removal) | `CheckpointLoaderSimple`, `CLIPTextEncode`, `FluxGuidance`, `EmptySD3LatentImage`, `KSampler`, `VAEDecode`, `SaveImage`, `BiRefNetRMBG`, `MaskToImage`                                           | `RMBG/BiRefNet/BiRefNet-general.safetensors`                                                         |                       884,878,856 |
| `find-parts`                      | `LoadImage`, `CheckpointLoaderSimple`, `CLIPTextEncode`, `SAM3_Detect`, `MaskToImage`, `ImageBatch`, `SaveImage`                                                                                 | `checkpoints/sam3.1_multiplex_fp16.safetensors`                                                      |                     1,745,546,848 |
| `make-frames` (burst)             | `UNETLoader`, `CLIPLoader`, `VAELoader`, `CLIPTextEncode`, `EmptyHunyuanLatentVideo`, `ModelSamplingSD3`, `KSampler`, `VAEDecode`, `SaveImage`                                                   | `diffusion_models/wan2.1_t2v_1.3B_fp16.safetensors`                                                  |                     2,838,303,560 |
| `make-frames` (burst)             | _(same graph)_                                                                                                                                                                                   | `text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors`                                               |                     6,735,906,897 |
| `make-frames` (burst)             | _(same graph)_                                                                                                                                                                                   | `vae/wan_2.1_vae.safetensors`                                                                        |                       253,815,318 |

## Delivery encoding settings and trial sizes

`encodeDeliveryVariants` encodes WebP (`quality: 82`, `alphaQuality: 90`, `effort: 4`) and AVIF (`quality: 55`, `effort: 4`) at full size and half size (`lanczos3` resize) without modifying or replacing the original picture:

| Trial picture          | Dimensions | Original PNG | Full WebP | Full AVIF | Half WebP | Half AVIF |
| ---------------------- | ---------- | -----------: | --------: | --------: | --------: | --------: |
| `generated-wizard.png` | 1544 × 772 |    597,707 B |  48,548 B |  26,966 B |  23,218 B |  13,955 B |
| `mascot-2-8-0.png`     | 768 × 768  |    753,015 B |  28,684 B |  18,612 B |  11,570 B |   7,545 B |
| `coin-mask-12-0.png`   | 768 × 768  |  1,650,501 B |  82,748 B |  50,322 B |  25,922 B |  13,700 B |

## Desktop CLI commands

Run on Desktop beside ComfyUI (`--host http://127.0.0.1:8188` by default), writing output images, timing, and `/system_stats` VRAM memory into `--out`:

```sh
node libs/shared/pictures/dist/cli.js redraw-neutral --input fox.png --out out/redraw
node libs/shared/pictures/dist/cli.js find-parts --input fox-neutral.png --out out/parts
node libs/shared/pictures/dist/cli.js paint-in --input fox-neutral.png --mask fox-joints.png --out out/paint
node libs/shared/pictures/dist/cli.js make-frames --out out/frames --count 16 --fps 24
```
